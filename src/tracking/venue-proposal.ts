import { z } from "zod";
import { FIELD_IDS, PITCH_LIMITS } from "./field";

/**
 * One proposed anchor from venue matching (tracker README, "Venue matching"), as the tracker sends it,
 * whether a coach uploads the file or the helper delivers it. `t` is the matched frame's time, in the time
 * base of the route that takes it.
 */
export const venueProposalSchema = z.object({
  t: z.number().min(0),
  venue: z.string().trim().min(1).max(200),
  field: z.enum(FIELD_IDS),
  size: z
    .object({
      length: z.number().min(PITCH_LIMITS.length[0]).max(PITCH_LIMITS.length[1]),
      width: z.number().min(PITCH_LIMITS.width[0]).max(PITCH_LIMITS.width[1]),
    })
    .nullish(),
  homography: z.array(z.number().finite()).length(9),
  inliers: z.int().min(0),
  alignment: z.number().min(-1).max(1),
});
