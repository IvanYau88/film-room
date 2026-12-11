import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { requireAdmin } from "@/tracking/server";
import { isRequestActive } from "@/tracking/types";
import { stageHeader } from "@/tracking/staging";
import { HttpError, isUuid, route, type Ctx } from "../../../../_lib";

/**
 * Start a browser upload of a finished tracker job (`src/tracking/upload.ts`): the body is the job's
 * header.json. Its chunks follow one per request, then a POST to the upload finishes it. Nothing changes
 * the film's tracking until then. While the helper is working on the film it is the one delivering, so a
 * browser upload is refused (409) rather than having the two replace each other's staged parts.
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireAdmin();
  const { id } = await params;
  const repo = await getRepo();
  if (!isUuid(id) || !(await repo.getFilm(id))) throw new HttpError(404, "Film not found");
  const request = await repo.getTrackingRequest(id);
  if (request && isRequestActive(request.status)) {
    throw new HttpError(409, "The tracking helper is working on this film; cancel its request before uploading a result");
  }
  return NextResponse.json(await stageHeader(repo, id, req), { status: 201 });
});
