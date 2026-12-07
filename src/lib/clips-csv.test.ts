import { describe, expect, it } from "vitest";
import { clipsCsv, csvFileName } from "./clips-csv";
import type { Clip } from "./types";

const clip = (over: Partial<Clip>): Clip => ({
  id: "c",
  filmId: "f",
  startSec: 0,
  endSec: 5,
  tag: "positive",
  note: "",
  coachNote: "",
  status: "accepted",
  source: "manual",
  transcript: null,
  unresolved: [],
  playerIds: [],
  createdAt: "",
  updatedAt: "",
  ...over,
});

describe("clipsCsv", () => {
  const roster = [
    { id: "a", name: "Zoë" },
    { id: "b", name: "Sam" },
  ];

  it("lists clips in time order with names and a link at the start", () => {
    const csv = clipsCsv(
      [clip({ startSec: 75.4, endSec: 80, tag: "coaching", note: "Face the thrower", playerIds: ["b"] }), clip({ startSec: 1, endSec: 6, playerIds: ["a", "b"] })],
      roster,
      "abc",
    );
    const lines = csv.replace(/^\uFEFF/, "").trimEnd().split("\r\n");
    expect(lines[0]).toBe("Start,End,Seconds,Kind,Players,Note,Coach note,Link");
    expect(lines[1]).toBe('0:01,0:06,5,Positive,"Zoë, Sam",,,https://www.youtube.com/watch?v=abc&t=1s');
    expect(lines[2]).toBe("1:15,1:20,4.6,Coaching point,Sam,Face the thrower,,https://www.youtube.com/watch?v=abc&t=75s");
  });

  it("quotes commas, quotes and new lines, and keeps formulas as text", () => {
    const csv = clipsCsv([clip({ note: 'He said "go", then\nwent', coachNote: "=SUM(A1)" })], roster, "abc");
    expect(csv).toContain('"He said ""go"", then\nwent",\'=SUM(A1),');
  });
});

describe("csvFileName", () => {
  it("keeps letters and digits", () => {
    expect(csvFileName("Practice: Mon/Nov 9")).toBe("Practice Mon Nov 9 clips.csv");
    expect(csvFileName("///")).toBe("film clips.csv");
  });
});
