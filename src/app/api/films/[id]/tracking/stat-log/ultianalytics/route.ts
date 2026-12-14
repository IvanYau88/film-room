import { NextResponse } from "next/server";
import { requireAdmin } from "@/tracking/server";
import { HttpError, route, type Ctx } from "../../../../../_lib";

/** A team's export is a few hundred kB a season; past this it is not one. */
const MAX_BYTES = 5_000_000;

/**
 * A team's raw stats from UltiAnalytics, by the team number in its link (`.../app/#/<team>/players`), for the
 * stat log panel to read. Only ever asks UltiAnalytics' own export for that number.
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  await params;
  const team = new URL(req.url).searchParams.get("team") ?? "";
  if (!/^\d{6,20}$/.test(team)) throw new HttpError(400, "Paste the team's UltiAnalytics link, the one with a long number in it.");
  let res: Response;
  try {
    res = await fetch(`https://www.ultianalytics.com/rest/view/team/${team}/stats/export`, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new HttpError(502, "UltiAnalytics did not answer. Download the stats file there and choose it here instead.");
  }
  const csv = res.ok ? await res.text() : "";
  if (!csv || csv.length > MAX_BYTES || !csv.startsWith("Date/Time")) {
    throw new HttpError(502, "UltiAnalytics did not send this team's stats. Check the link, or download the stats file there and choose it here.");
  }
  return NextResponse.json({ csv });
});
