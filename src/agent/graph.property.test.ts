import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { normalizeName } from "@/lib/roster-match";
import { resolveMentions, runAgentTurn } from "./graph";
import { MemoryClipStore, fakeLlm, words } from "./testing";

// Property tests for bugs fixed in the voice agent: each states the rule the fix set, for anything the coach says.

const NAMES = ["Joel", "Rory", "Otis", "Remy", "Selene", "Jens", "Joey", "Bart"];
const roster = NAMES.map((name) => ({ id: name.toLowerCase(), name }));

/** A name as speech-to-text may hear it: right, or with a letter changed, dropped or added. */
const heard = fc
  .record({
    name: fc.constantFrom(...NAMES),
    slip: fc.constantFrom("none", "none", "change", "drop", "add"),
    at: fc.nat(),
    letter: fc.constantFrom(..."abcdeijlnorsty"),
    upper: fc.boolean(),
    trailing: fc.constantFrom("", "'s", ","),
  })
  .map(({ name, slip, at, letter, upper, trailing }) => {
    const k = at % name.length;
    const said = slip === "change" ? name.slice(0, k) + letter + name.slice(k + 1) : slip === "drop" ? name.slice(0, k) + name.slice(k + 1) : slip === "add" ? name.slice(0, k) + letter + name.slice(k) : name;
    return (upper ? said.toUpperCase() : said) + trailing;
  });
const mention = fc.oneof(heard, fc.tuple(heard, fc.constantFrom("number four", "again", "the handler")).map(([n, tail]) => `${n} ${tail}`), fc.constantFrom("the bar", "nobody", "that guy"));

describe("names the coach says", () => {
  // b43bb94: a spoken name close to a roster name ("Tory" when the roster has Rory) went onto the clip silently.
  // Only a name said exactly is applied; a close one is offered to the reviewer, and everything else is listed.
  it("go onto a clip only when said exactly; a close name is offered, never applied", () => {
    fc.assert(
      fc.property(fc.array(mention, { maxLength: 5 }), fc.array(fc.oneof(heard, fc.constantFrom("was", "late", "on", "the", "swing", "bar")), { maxLength: 8 }), (mentions, textWords) => {
        const text = textWords.join(" ");
        const { playerIds, unresolved, fuzzy } = resolveMentions(mentions, text, roster);
        const said = (m: string) => new Set([normalizeName(m), ...m.split(/\s+/).map(normalizeName)].filter(Boolean));
        const exactIn = (m: string) => roster.filter((p) => said(m).has(normalizeName(p.name)));
        const verbatim = roster.filter((p) => text.split(/\s+/).map(normalizeName).includes(normalizeName(p.name)));
        const expected = new Set([...mentions.flatMap((m) => (exactIn(m).length === 1 ? [exactIn(m)[0]!.id] : [])), ...verbatim.map((p) => p.id)]);
        expect(new Set(playerIds)).toEqual(expected);
        // Every mention that was not applied is surfaced, with why; the same name said again is asked about once.
        const once = mentions.filter((m, k) => mentions.findIndex((o) => normalizeName(o) === normalizeName(m)) === k);
        expect(unresolved.map((u) => u.mention)).toEqual(once.filter((m) => exactIn(m).length !== 1));
        for (const u of unresolved) {
          if (u.reason === "near") expect(u.candidateIds).toHaveLength(1);
          if (u.reason === "unknown") expect(u.candidateIds).toEqual([]);
          if (u.reason === "ambiguous") expect(u.candidateIds.length).toBeGreaterThan(1);
        }
        expect(fuzzy.map((f) => f.heard)).toEqual(unresolved.filter((u) => u.reason === "near").map((u) => u.mention));
      }),
    );
  });
});

describe("voice commands", () => {
  const llm = () =>
    fakeLlm({
      segmentation: (req) => ({ thoughts: [{ startWord: 0, endWord: String(req.prompt).split("\n").length - 2, mentions: [] }] }),
      clip_draft: () => ({ tag: "coaching", summary: "A note." }),
    });
  const command = fc.constantFrom(
    "undo that",
    "scratch that",
    "delete the last clip",
    "make that longer",
    "make it longer by five seconds",
    "extend that clip a bit longer",
    "mark that for Joel",
    "tag it for Rory and Otis",
    "add that to Remy",
  );

  // b43bb94: an accepted clip may already be on a player's page. A stray "undo that", or a command spoken days
  // later, must never delete or change it.
  it("never delete or change a clip that is already accepted", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(command, { minLength: 1, maxLength: 4 }), fc.boolean(), async (commands, byVoice) => {
        const store = new MemoryClipStore();
        store.seed("film1", { id: "accepted", startSec: 20, endSec: 30, playerIds: ["selene"], voice: byVoice, pending: false });
        const before = JSON.stringify(store.clips);
        for (const said of commands) {
          const events = await runAgentTurn({ llm: llm(), clips: store }, { filmId: "film1", durationSec: 600, roster, words: words(said, 100) });
          expect(events.every((e) => e.type === "notice")).toBe(true);
        }
        expect(JSON.stringify(store.clips)).toBe(before);
      }),
      { numRuns: 25 },
    );
  });
});
