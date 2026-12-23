// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePollEffect } from "./use-poll";

let hidden = false;
const show = (visible: boolean) => {
  hidden = !visible;
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("asks nothing while the tab is hidden, at once when it is shown, and never after it stopped", async () => {
  const ask = vi.fn(async () => 1000);
  const { unmount } = renderHook(() => usePollEffect(() => ask, []));
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  await wait(2000);
  expect(ask).toHaveBeenCalledTimes(3);
  show(false);
  await wait(60_000);
  expect(ask).toHaveBeenCalledTimes(3);
  show(true);
  await wait(0);
  expect(ask).toHaveBeenCalledTimes(4);
  // Hidden and shown again between two questions: still one poll, at its own pace.
  show(false);
  show(true);
  await wait(1000);
  expect(ask).toHaveBeenCalledTimes(5);
  show(false);
  await wait(1000);
  unmount();
  show(true);
  await wait(60_000);
  expect(ask).toHaveBeenCalledTimes(5);
});
