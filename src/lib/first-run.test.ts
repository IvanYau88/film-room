import { describe, expect, it } from "vitest";
import { setupSteps } from "./first-run";

describe("setupSteps", () => {
  it("marks each step done once what it asks for exists", () => {
    const fresh = setupSteps({ players: 0, films: 0, clips: 0, teamAccounts: 0 });
    expect(fresh.map((s) => s.key)).toEqual(["roster", "film", "clips", "invite"]);
    expect(fresh.every((s) => !s.done)).toBe(true);
    const some = setupSteps({ players: 20, films: 0, clips: 0, teamAccounts: 1 });
    expect(some.filter((s) => s.done).map((s) => s.key)).toEqual(["roster", "invite"]);
  });
});
