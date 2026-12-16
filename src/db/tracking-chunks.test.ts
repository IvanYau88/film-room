import { describe, expect, it, vi } from "vitest";
import { createChunkReader } from "./tracking-chunks";

const rows = (run: string, indexes: number[]) =>
  indexes.map((index) => ({ index, data: Buffer.from(run + index) })).reverse();

describe("tracking chunk reads", () => {
  it("shares in-flight reads, fetches only gaps in one query and preserves playback order", async () => {
    const load = vi.fn(async (run: string, indexes: number[]) => rows(run, indexes));
    const read = createChunkReader(load);
    const [a, b] = await Promise.all([read("a", [2, 3]), read("a", [1, 2, 3, 4])]);
    expect(a.map(String)).toEqual(["a2", "a3"]);
    expect(b.map(String)).toEqual(["a1", "a2", "a3", "a4"]);
    expect((await read("a", [1, 3])).map(String)).toEqual(["a1", "a3"]);
    expect((await read("b", [2])).map(String)).toEqual(["b2"]);
    expect(await read("a", [])).toEqual([]);
    expect(load.mock.calls).toEqual([["a", [2, 3]], ["a", [1, 4]], ["b", [2]]]);
  });

  it("evicts least recently used bytes and serves oversized chunks without retaining them", async () => {
    const load = vi.fn(async (run: string, indexes: number[]) => rows(run, indexes));
    const read = createChunkReader(load, 4);
    await read("a", [1, 2]);
    await read("a", [1]);
    await read("a", [3]);
    expect((await read("huge", [0])).map(String)).toEqual(["huge0"]);
    await read("huge", [0]);
    await read("a", [1, 2, 3]);
    expect(load.mock.calls).toEqual([["a", [1, 2]], ["a", [3]], ["huge", [0]], ["huge", [0]], ["a", [2]]]);
  });

  it("retries failed or absent rows without poisoning overlapping queries", async () => {
    const load = vi.fn(async (run: string, indexes: number[]) => rows(run, indexes))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(rows("a", [1]));
    const read = createChunkReader(load);
    await expect(read("a", [1, 2])).rejects.toThrow("offline");
    expect(await read("a", [1, 2])).toEqual([Buffer.from("a1"), undefined]);
    expect((await read("a", [1, 2])).map(String)).toEqual(["a1", "a2"]);
    expect(load.mock.calls.at(-1)).toEqual(["a", [2]]);
  });
});
