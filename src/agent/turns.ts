import type { TimedWord } from "./types";

/** The most words, and letters in a word, that one agent turn takes (`/api/agent/turn`). A typed link can be long. */
export const MAX_TURN_WORDS = 600;
export const MAX_WORD_LENGTH = 500;

export const endsSentence = (word: TimedWord) => /[.!?]["')\]]*$/.test(word.text);

/** Speech too long for one turn as several, cut after a sentence where there is one. */
export function splitTurns(words: TimedWord[]): TimedWord[][] {
  const turns: TimedWord[][] = [];
  let rest = words;
  while (rest.length > MAX_TURN_WORDS) {
    const cut = rest.slice(0, MAX_TURN_WORDS).findLastIndex(endsSentence) + 1 || MAX_TURN_WORDS;
    turns.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  return rest.length > 0 ? [...turns, rest] : turns;
}
