import { expect, it } from "vitest";
import { dropFarWindows, onEnterWindow } from "./playback-windows";

it("asks once on entering a window, however many frames are drawn and whether or not it loaded", () => {
  const asked: number[] = [];
  const enter = onEnterWindow(20, (start) => asked.push(start));
  for (let f = 0; f < 600; f++) expect(enter(41 + f / 60)).toBe(40);
  expect(asked).toEqual([40, 60]);
  // The next window, then a seek back: what failed is asked for again.
  enter(60);
  enter(45);
  expect(asked).toEqual([40, 60, 60, 80, 40, 60]);
});

it("never drops the window playing or the next one, whichever loaded last", () => {
  const windows = new Map([0, 20, 40, 400, 420].map((s) => [s, s]));
  expect(dropFarWindows(windows, 400, 4)).toEqual([0]);
  expect([...windows.keys()]).toEqual([20, 40, 400, 420]);
});
