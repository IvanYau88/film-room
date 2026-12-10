import { describe, expect, it } from "vitest";
import { parseCommand } from "./commands";

describe("parseCommand", () => {
  it.each(["undo", "Undo that.", "okay, undo", "scratch that", "delete that clip", "remove the last clip"])(
    "recognises undo: %s",
    (s) => expect(parseCommand(s)).toEqual({ type: "undo" }),
  );

  it("recognises make that clip longer", () => {
    expect(parseCommand("Make that clip longer.")).toEqual({ type: "longer" });
    expect(parseCommand("make that a little longer")).toEqual({ type: "longer" });
    expect(parseCommand("extend that clip longer by 5 seconds")).toEqual({ type: "longer", seconds: 5 });
    expect(parseCommand("make it longer by two seconds")).toEqual({ type: "longer", seconds: 2 });
  });

  it("recognises mark that for <name>", () => {
    expect(parseCommand("Mark that for Joel.")).toEqual({ type: "mark", names: ["Joel"] });
    expect(parseCommand("mark that for Rory and Otis")).toEqual({ type: "mark", names: ["Rory", "Otis"] });
    expect(parseCommand("tag this to Joel, Rory & Kofi")).toEqual({ type: "mark", names: ["Joel", "Rory", "Kofi"] });
  });

  it("keeps the spoken casing of names so unknown names read naturally", () => {
    expect(parseCommand("mark that for Dave")).toEqual({ type: "mark", names: ["Dave"] });
  });

  it("treats ordinary commentary as commentary", () => {
    expect(parseCommand("I would undo that throw and go to the open side")).toBeNull();
    expect(parseCommand("Mark that for the next drill we run on Tuesday")).toBeNull();
    expect(parseCommand("Joel made that clip longer than it needed to be")).toBeNull();
    expect(parseCommand("make that longer by a lot of seconds")).toBeNull();
    expect(parseCommand("")).toBeNull();
  });
});
