// @vitest-environment happy-dom
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useLoad } from "./use-load";

/** A load the test answers by hand: each call is kept with its key and signal. */
function controlled() {
  const calls: Array<{ key: string; signal: AbortSignal; resolve: (v: string) => void; reject: (e: unknown) => void }> = [];
  const loadFor = (key: string) => (signal: AbortSignal) =>
    new Promise<string>((resolve, reject) => calls.push({ key, signal, resolve, reject }));
  return { calls, loadFor };
}

describe("useLoad", () => {
  it("loads for its key, and is loading until the answer is in", async () => {
    const { calls, loadFor } = controlled();
    const { result } = renderHook(({ k }) => useLoad(k, loadFor(k)), { initialProps: { k: "a" } });
    expect(result.current).toMatchObject({ data: undefined, loading: true, error: null });
    await act(async () => calls[0]!.resolve("A"));
    expect(result.current).toMatchObject({ data: "A", loading: false, error: null });
  });

  it("never lets a slow answer for an old key overwrite the new one, and aborts the old request", async () => {
    const { calls, loadFor } = controlled();
    const { result, rerender } = renderHook(({ k }) => useLoad(k, loadFor(k)), { initialProps: { k: "a" } });
    rerender({ k: "b" });
    expect(calls[0]!.signal.aborted).toBe(true);
    await act(async () => calls[1]!.resolve("B"));
    await act(async () => calls[0]!.resolve("A, late"));
    expect(result.current.data).toBe("B");
  });

  it("loads nothing for a null key", () => {
    const { calls, loadFor } = controlled();
    const { result } = renderHook(() => useLoad<string>(null, loadFor("none")));
    expect(calls).toHaveLength(0);
    expect(result.current).toMatchObject({ data: undefined, loading: false, error: null });
  });

  it("keeps the last answer while a new key loads, only when asked to", async () => {
    const { calls, loadFor } = controlled();
    const kept = renderHook(({ k }) => useLoad(k, loadFor(k), { keep: true }), { initialProps: { k: "a" } });
    await act(async () => calls[0]!.resolve("A"));
    kept.rerender({ k: "b" });
    expect(kept.result.current).toMatchObject({ data: "A", loading: true });

    const fresh = renderHook(({ k }) => useLoad(k, loadFor(k)), { initialProps: { k: "a" } });
    await act(async () => calls[2]!.resolve("A"));
    fresh.rerender({ k: "b" });
    expect(fresh.result.current).toMatchObject({ data: undefined, loading: true });
  });

  it("gives the error's message, or the fallback for something that is not an Error", async () => {
    const { calls, loadFor } = controlled();
    const { result, rerender } = renderHook(({ k }) => useLoad(k, loadFor(k), { failure: "Could not load it" }), {
      initialProps: { k: "a" },
    });
    await act(async () => calls[0]!.reject(new Error("The server said no")));
    expect(result.current).toMatchObject({ data: undefined, loading: false, error: "The server said no" });
    rerender({ k: "b" });
    await act(async () => calls[1]!.reject("nope"));
    expect(result.current.error).toBe("Could not load it");
  });

  it("replaces the answer with set, and loads again with reload", async () => {
    const { calls, loadFor } = controlled();
    const { result } = renderHook(() => useLoad("a", loadFor("a")));
    await act(async () => calls[0]!.resolve("A"));
    act(() => result.current.set("A, saved"));
    expect(result.current.data).toBe("A, saved");
    act(() => result.current.reload());
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => calls[1]!.resolve("A again"));
    expect(result.current.data).toBe("A again");
  });

  it("does not load again when only the load function changes", async () => {
    const { calls, loadFor } = controlled();
    const { rerender } = renderHook(() => useLoad("a", loadFor("a")));
    rerender();
    rerender();
    expect(calls).toHaveLength(1);
  });
});
