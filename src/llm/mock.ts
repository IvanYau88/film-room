import type { GenerateRequest, LlmClient } from "./types";

/**
 * Offline stand-in for development and end-to-end checks (LLM_PROVIDER=mock).
 * It answers from simple keyword rules over the prompt, so its tags and
 * summaries are not real analysis. Never use it for actual film review.
 */
const POSITIVE = /\b(great|good|nice|love|awesome|perfect|well done|beautiful|clean|strong)\b/i;
const NEGATIVE = /\b(turnover|dropped|drop|late|bad|missed|miss|mistake|wrong|poor|slow|overthrow)\b/i;
const COMMON_CAPITALISED = new Set(["I", "The", "That", "This", "He", "She", "We", "They", "It", "And", "But", "So", "Okay", "Ok", "Nice", "Great", "Good"]);

function segmentation(prompt: string) {
  const words = prompt
    .split("\n")
    .slice(1)
    .map((line) => line.split("\t"))
    .filter((p): p is [string, string] => p.length === 2);
  const mentions = words
    .map(([, w], i) => ({ w: w.replace(/[^A-Za-z']/g, "").replace(/'s$/, ""), i }))
    .filter(({ w, i }) => w && /^[A-Z]/.test(w) && !COMMON_CAPITALISED.has(w) && (i > 0 || w.length > 3));
  return {
    thoughts: words.length ? [{ startWord: 0, endWord: words.length - 1, mentions: [...new Set(mentions.map((m) => m.w))] }] : [],
  };
}

function clipDraft(prompt: string) {
  const comment = /COMMENT: (.*)$/s.exec(prompt)?.[1]?.trim() ?? "";
  const tag = NEGATIVE.test(comment) ? "negative" : POSITIVE.test(comment) ? "positive" : "coaching";
  return { tag, summary: comment.length > 140 ? `${comment.slice(0, 137)}...` : comment };
}

function playerSummary(prompt: string) {
  const clips = [...prompt.matchAll(/^\[(\d+)\] .*?tag=(\w+)/gm)].map((m) => ({ ref: Number(m[1]), tag: m[2]! }));
  const pick = (tag: string) => {
    const refs = clips.filter((c) => c.tag === tag).map((c) => c.ref).slice(0, 3);
    return refs.length ? [{ text: `Mock summary of ${refs.length} ${tag} clip(s) (development provider).`, clips: refs }] : [];
  };
  return { strengths: pick("positive"), recurringIssues: pick("negative"), coachingPoints: pick("coaching") };
}

export function createMockClient(): LlmClient {
  return {
    model: "mock",
    async generate<T>(request: GenerateRequest<T>): Promise<T> {
      const raw =
        request.task === "segmentation"
          ? segmentation(request.prompt)
          : request.task === "clip_draft"
            ? clipDraft(request.prompt)
            : request.task === "player_summary"
              ? playerSummary(request.prompt)
              : null;
      if (raw === null) throw new Error(`mock LLM has no answer for task "${request.task}"`);
      return request.schema.parse(raw);
    },
  };
}
