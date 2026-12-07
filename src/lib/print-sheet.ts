import { filmName } from "./film-title";
import { CLIP_TAGS, type ClipTag, type ClipWithFilm } from "./types";

export interface SheetClip {
  id: string;
  film: string;
  playedOn: string;
  startSec: number;
  endSec: number;
  note: string;
}

/**
 * A player's clips for the printed sheet: grouped by kind (positive, negative, coaching point), newest film first
 * and in time order within a film. Only what the player sees: the note, never the coach note.
 */
export function sheetGroups(clips: readonly ClipWithFilm[]): { tag: ClipTag; clips: SheetClip[] }[] {
  const rows = clips.map((c) => {
    const name = filmName(c.film.title, c.film.filmedOn);
    return { tag: c.tag, row: { id: c.id, film: name.display, playedOn: name.playedOn, startSec: c.startSec, endSec: c.endSec, note: c.note } };
  });
  return CLIP_TAGS.map((tag) => ({
    tag,
    clips: rows
      .filter((r) => r.tag === tag)
      .map((r) => r.row)
      .sort((a, b) => b.playedOn.localeCompare(a.playedOn) || a.startSec - b.startSec),
  })).filter((g) => g.clips.length > 0);
}
