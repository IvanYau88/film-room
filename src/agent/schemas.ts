import { z } from "zod";

export const segmentationSchema = z.object({
  thoughts: z.array(
    z.object({
      startWord: z.number().int().describe("Index of the first word of the thought"),
      endWord: z.number().int().describe("Index of the last word of the thought (inclusive)"),
      mentions: z.array(z.string()).describe("Names of people, exactly as spoken"),
    }),
  ),
});
export type Segmentation = z.infer<typeof segmentationSchema>;

export const clipDraftSchema = z.object({
  tag: z.enum(["positive", "negative", "coaching"]),
  summary: z.string().describe("One short sentence summarising the reviewer's comment"),
});
export type ClipDraftOutput = z.infer<typeof clipDraftSchema>;
