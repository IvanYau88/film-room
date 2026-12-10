/**
 * Keys for answering one naming question in the Name tab (README "Name players"): Enter takes what is proposed
 * (a name, a check, a set), N says "Not them", S skips. 1 to 3 (the likely names) are the "Who is this?"
 * panel's own (`track-identify.tsx`).
 */
export type NamingAnswer = "yes" | "not" | "skip";

/** Where the key was pressed: in a text field, on a button or link, or anywhere else on the page. */
export type KeyPlace = "typing" | "control" | "page";

export interface KeyLike {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

/**
 * What a key press answers, or null. Nothing while typing (N and S start names), and Enter on a focused button
 * or link stays that control's own, as a keyboard user expects.
 */
export function namingAnswer(e: KeyLike, place: KeyPlace): NamingAnswer | null {
  if (e.altKey || e.ctrlKey || e.metaKey || place === "typing") return null;
  if (e.key === "Enter") return place === "control" ? null : "yes";
  const k = e.key.toLowerCase();
  if (k === "n") return "not";
  if (k === "s") return "skip";
  return null;
}
