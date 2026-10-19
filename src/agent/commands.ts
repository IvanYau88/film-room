import type { VoiceCommand } from "./types";

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

const UNDO = /^(?:ok(?:ay)?,? )?(?:please )?(?:undo|scratch)(?: that| it| the last(?: one| clip)?)?$|^(?:delete|remove|cancel) (?:that|the last)(?: one| clip)?$|^(?:delete|remove|cancel) (?:that |the last )?clip$/i;
const LONGER =
  /^(?:please )?(?:make|extend|stretch) (?:that|this|it|the (?:last )?clip)(?: clip| one)?(?: a (?:bit|little))? longer(?: by (\d+|\w+) seconds?)?$/i;
const MARK = /^(?:please )?(?:mark|tag|assign|add|give)(?: that| this| it| the (?:last )?clip)?(?: clip)? (?:for|to) (.+)$/i;

function clean(sentence: string): string {
  return sentence
    .trim()
    .replace(/[.!?,;:]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function splitNames(raw: string): string[] {
  return raw
    .replace(/\bplease\b/gi, "")
    .split(/\s*(?:,|&|\band\b)\s*/i)
    .map((n) => n.replace(/[.!?]+$/g, "").trim())
    .filter(Boolean);
}

/**
 * Recognises a whole spoken sentence as a command. Deliberately strict:
 * a sentence that merely contains "undo" or "mark" is commentary, not a command.
 */
export function parseCommand(sentence: string): VoiceCommand | null {
  const text = clean(sentence);
  if (!text) return null;

  if (UNDO.test(text)) return { type: "undo" };

  const longer = LONGER.exec(text);
  if (longer) {
    const raw = longer[1]?.toLowerCase();
    const seconds = raw === undefined ? undefined : /^\d+$/.test(raw) ? Number(raw) : NUMBER_WORDS[raw];
    if (raw !== undefined && seconds === undefined) return null;
    return seconds === undefined ? { type: "longer" } : { type: "longer", seconds };
  }

  const mark = MARK.exec(text);
  if (mark) {
    const names = splitNames(mark[1]!);
    // Names are one or two words; a longer tail is ordinary speech ("mark that for the next drill").
    if (names.length > 0 && names.length <= 4 && names.every((n) => n.split(" ").length <= 2)) {
      return { type: "mark", names };
    }
  }
  return null;
}
