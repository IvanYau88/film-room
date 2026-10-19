import { parseCommand } from "./commands";
import { segmentationSchema, type Segmentation } from "./schemas";
import { SEGMENT_SYSTEM, segmentPrompt } from "./prompts";
import type { Segment, TimedWord, VoiceCommand } from "./types";
import type { LlmClient } from "@/llm";

/** A chunk this short is chatter ("nice", "okay so"), not a play comment. */
export const MIN_COMMENT_WORDS = 3;

export function splitSentences(words: TimedWord[]): TimedWord[][] {
  const sentences: TimedWord[][] = [];
  let current: TimedWord[] = [];
  for (const word of words) {
    current.push(word);
    if (/[.!?]["')\]]*$/.test(word.text)) {
      sentences.push(current);
      current = [];
    }
  }
  if (current.length) sentences.push(current);
  return sentences;
}

export const joinWords = (words: TimedWord[]) => words.map((w) => w.text).join(" ");

/**
 * Pull whole-sentence voice commands out of the transcript. What remains,
 * grouped into runs of consecutive sentences, is commentary about plays.
 */
export function extractCommands(words: TimedWord[]): { commands: VoiceCommand[]; chunks: TimedWord[][] } {
  const commands: VoiceCommand[] = [];
  const chunks: TimedWord[][] = [];
  let run: TimedWord[] = [];
  const flush = () => {
    if (run.length) chunks.push(run);
    run = [];
  };
  for (const sentence of splitSentences(words)) {
    const command = parseCommand(joinWords(sentence));
    if (command) {
      commands.push(command);
      flush();
    } else {
      run.push(...sentence);
    }
  }
  flush();
  return { commands, chunks };
}

function isValid(seg: Segmentation, wordCount: number): boolean {
  let previousEnd = -1;
  for (const t of seg.thoughts) {
    if (t.startWord < 0 || t.endWord < t.startWord || t.endWord >= wordCount) return false;
    if (t.startWord <= previousEnd) return false;
    previousEnd = t.endWord;
  }
  return true;
}

function toSegment(words: TimedWord[], mentions: string[]): Segment {
  const first = words[0]!;
  const last = words[words.length - 1]!;
  return {
    text: joinWords(words),
    start: Math.min(...words.map((w) => w.start)),
    end: Math.max(last.end, first.end, ...words.map((w) => w.end)),
    mentions: [...new Set(mentions.map((m) => m.trim()).filter(Boolean))],
  };
}

/**
 * Cut one run of commentary into per-play thoughts with the LLM. The model
 * only picks word index ranges; times always come from the transcript. A
 * malformed answer or a failed call falls back to treating the run as one thought.
 */
export async function segmentChunk(
  llm: LlmClient,
  chunk: TimedWord[],
): Promise<{ segments: Segment[]; usedFallback: boolean }> {
  try {
    const result = await llm.generate({
      task: "segmentation",
      system: SEGMENT_SYSTEM,
      prompt: segmentPrompt(chunk),
      schema: segmentationSchema,
    });
    if (!isValid(result, chunk.length)) throw new Error("invalid thought ranges");
    const segments = result.thoughts
      .map((t) => toSegment(chunk.slice(t.startWord, t.endWord + 1), t.mentions))
      .filter((s) => s.text.split(/\s+/).length >= MIN_COMMENT_WORDS);
    return { segments, usedFallback: false };
  } catch {
    return { segments: [toSegment(chunk, [])], usedFallback: true };
  }
}
