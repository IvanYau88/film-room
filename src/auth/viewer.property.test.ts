import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ClipWithFilm, Player } from "@/lib/types";
import { clipForPlayer } from "./viewer";

// Property test for the first rule in CLAUDE.md, set when player sign-in came in (dbb86b4): a player sees only
// their own accepted clips, and clipForPlayer builds what is sent field by field so nothing new leaks.

const PLAYER: Player = { id: "00000000-0000-4000-8000-0000000000aa", slug: "joel", name: "Joel" };

describe("a clip as a player sees it", () => {
  /** Text that must never reach a player: found again in what is sent if it leaks. */
  const secretText = fc.stringMatching(/^[a-z]{12,20}$/).map((s) => `SECRET-${s}`);
  const clip = fc.record({
    coachNote: secretText,
    transcript: fc.option(secretText),
    heard: fc.array(secretText, { maxLength: 3 }),
    others: fc.array(fc.uuid({ version: 4 }), { maxLength: 4 }),
    status: fc.constantFrom("pending" as const, "accepted" as const),
    source: fc.constantFrom("manual" as const, "voice" as const, "tracking" as const),
    later: secretText,
    teams: fc.array(secretText, { maxLength: 2 }),
  });

  it("carries no coach note, transcript, other player, or field added to clips later", () => {
    fc.assert(
      fc.property(clip, (c) => {
        const full = {
          id: "clip-1",
          filmId: "film-1",
          startSec: 10,
          endSec: 20,
          tag: "coaching",
          note: "Cut earlier",
          coachNote: c.coachNote,
          status: c.status,
          source: c.source,
          transcript: c.transcript,
          unresolved: c.heard.map((mention) => ({ mention, reason: "unknown" as const, candidateIds: c.others })),
          playerIds: [PLAYER.id, ...c.others],
          createdAt: "2026-11-09T10:00:00Z",
          updatedAt: "2026-11-09T10:00:00Z",
          film: { id: "film-1", title: "11 9 practice", youtubeId: "abc", filmedOn: "2026-11-09", durationSec: 3600, teams: c.teams, addedLater: c.later },
          addedLater: c.later,
        } as ClipWithFilm;
        const seen = clipForPlayer(full, PLAYER.id);
        const sent = JSON.stringify(seen);
        expect(sent).not.toContain("SECRET-");
        for (const other of c.others) expect(sent).not.toContain(other);
        expect(seen.playerIds).toEqual([PLAYER.id]);
        expect(seen.note).toBe("Cut earlier");
        expect([seen.startSec, seen.endSec, seen.tag, seen.film.title]).toEqual([10, 20, "coaching", "11 9 practice"]);
      }),
    );
  });
});
