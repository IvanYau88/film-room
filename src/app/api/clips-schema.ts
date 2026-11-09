import { z } from "zod";
import { CLIP_TAGS } from "@/lib/types";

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
      reason: z.enum(["ambiguous", "unknown"]),
      candidateIds: z.array(z.uuid()),
    }),
  ),
};
