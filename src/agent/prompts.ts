import type { TimedWord } from "./types";

export const SEGMENT_SYSTEM = `You help a player review ultimate frisbee game film. You receive what the reviewer said out loud while watching, as numbered words from a speech-to-text transcript. You cannot see the video and must not guess what happened on the field.

Split the words into thoughts: one thought per play or per piece of feedback. A thought is a contiguous range of word indexes (inclusive). Skip filler and chatter that is not feedback about a play ("okay", "let me rewind", "uh").
For each thought, list the names of people the reviewer mentioned, exactly as spoken, even if they look misspelled. Only list people, never roles, positions or places. If nobody is named, return an empty list.
If there is no feedback at all, return no thoughts.`;

export function segmentPrompt(words: TimedWord[]): string {
  return `WORDS:\n${words.map((w, i) => `${i}\t${w.text}`).join("\n")}`;
}

export const DRAFT_SYSTEM = `You write a short note for one clip in an ultimate frisbee film review. You are given the reviewer's own words about a play. You cannot see the video, so use only what the reviewer said and never add details about the play that they did not state.

Write a summary: one short sentence in plain language that keeps the reviewer's point and names the players involved if they were named.
Choose a tag from what was said:
- positive: praise, a good play, something to repeat.
- negative: a mistake, turnover, missed assignment, something that went wrong.
- coaching: a teaching point, a suggestion, or what to do differently next time.
If the tone is unclear, choose coaching.`;

export function draftPrompt(text: string, playerNames: string[]): string {
  const players = playerNames.length ? playerNames.join(", ") : "(none identified)";
  return `PLAYERS: ${players}\nCOMMENT: ${text}`;
}
