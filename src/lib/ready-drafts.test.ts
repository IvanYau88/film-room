import { describe, expect, it } from "vitest";
import { readyDrafts } from "./ready-drafts";
import type { UnresolvedMention } from "./types";

const clip = (id: string, status: "pending" | "accepted", unresolved: UnresolvedMention[] = []) => ({ id, status, unresolved });

describe("readyDrafts", () => {
  it("keeps pending clips with every name settled", () => {
    const heard: UnresolvedMention = { mention: "Josy", reason: "near", candidateIds: ["josh"] };
    const clips = [clip("a", "pending"), clip("b", "pending", [heard]), clip("c", "accepted"), clip("d", "pending")];
    expect(readyDrafts(clips).map((c) => c.id)).toEqual(["a", "d"]);
  });
});
