import { describe, expect, it } from "vitest";
import { suggestKey } from "./suggest-cache";

describe("suggestKey", () => {
  const base = {
    runId: "r",
    tracks: [],
    labels: [{ id: "1", trackId: 1, playerId: "a", startT: 0, endT: 5 }],
    hidden: [3, 2],
    rejected: new Map([["a", new Set([4, 1])]]),
    sceneCuts: [],
    aspect: 16 / 9,
  };

  it("ignores order and changes with any name, hidden track or answer", () => {
    expect(suggestKey(base)).toBe(suggestKey({ ...base, hidden: [2, 3], rejected: new Map([["a", new Set([1, 4])]]) }));
    expect(suggestKey(base)).not.toBe(suggestKey({ ...base, labels: [{ ...base.labels[0]!, endT: 6 }] }));
    expect(suggestKey(base)).not.toBe(suggestKey({ ...base, hidden: [2] }));
    expect(suggestKey(base)).not.toBe(suggestKey({ ...base, rejected: new Map() }));
    expect(suggestKey(base)).not.toBe(suggestKey({ ...base, runId: "s" }));
  });
});
