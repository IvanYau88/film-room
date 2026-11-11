import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { requireCoach } from "@/tracking/server";
import { stageHeader } from "@/tracking/staging";
import { HttpError, isUuid, route, type Ctx } from "../../../../_lib";

/**
 * Start a browser upload of a finished tracker job (`src/tracking/upload.ts`): the body is the job's
 * header.json. Its chunks follow one per request, then a POST to the upload finishes it. Nothing changes
 * the film's tracking until then.
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  await requireCoach();
  const { id } = await params;
  const repo = await getRepo();
  if (!isUuid(id) || !(await repo.getFilm(id))) throw new HttpError(404, "Film not found");
  return NextResponse.json(await stageHeader(repo, id, req), { status: 201 });
});
