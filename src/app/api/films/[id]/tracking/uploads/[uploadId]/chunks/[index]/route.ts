import { NextResponse } from "next/server";
import { getRepo } from "@/db";
import { requireCoach } from "@/tracking/server";
import { stageChunk } from "@/tracking/staging";
import { HttpError, isUuid, route, type Ctx } from "../../../../../../../_lib";

/** One chunk of an upload, as the worker wrote it (`chunks/NNNN.json.gz`), checked when the upload finishes. */
export const PUT = route(async (req: Request, { params }: Ctx<"id" | "uploadId" | "index">) => {
  await requireCoach();
  const { id, uploadId, index } = await params;
  if (!isUuid(id)) throw new HttpError(404, "Not found");
  await stageChunk(await getRepo(), id, uploadId, index, req);
  return new NextResponse(null, { status: 204 });
});
