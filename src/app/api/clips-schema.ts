import { z } from "zod";
import { CLIP_TAGS } from "@/lib/types";
import { MAX_STROKE_POINTS, PEN_COLOR_NAMES, PEN_TOOLS } from "@/pen/strokes";

export const clipFields = {
  startSec: z.number().min(0),
  endSec: z.number().min(0),
  tag: z.enum(CLIP_TAGS),
  note: z.string().max(2000),
  coachNote: z.string().max(2000),
  status: z.enum(["pending", "accepted"]),
  playerIds: z.array(z.uuid()).max(30),
  unresolved: z.array(
    z.object({
      mention: z.string().max(100),
      reason: z.enum(["ambiguous", "unknown", "near"]),
      candidateIds: z.array(z.uuid()),
    }),
  ),
};

/** A stroke as the browser sends it (its id is in the URL). */
export const strokeBody = z.object({
  tool: z.enum(PEN_TOOLS),
  color: z.enum(PEN_COLOR_NAMES),
  atSec: z.number().min(0).max(24 * 3600),
  frozen: z.boolean(),
  points: z
    .array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(3600)]))
    .min(1)
    .max(MAX_STROKE_POINTS),
});
