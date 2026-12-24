// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { FIELDS } from "@/tracking/field";
import type { TrackingRunInfo } from "@/tracking/types";
import { FieldMap } from "./field-map";
import { MainFollow } from "./main-follow";
import type { PlayerHandle } from "./youtube-player";

/** A coach paused at 45 s, on a server that fails until `serve` is called. */
function paused(answer: unknown) {
  const run = { id: "run-1", youtubeOffsetSec: 0, width: 1920, height: 1080, processFps: 15 } as TrackingRunInfo;
  const player = { current: { getTime: () => 45, isPlaying: () => false, getPlaybackRate: () => 1 } as PlayerHandle };
  const fetch = vi.fn(async (path: string) => Response.json({ path }, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  return {
    props: { filmId: "film-1", run, player },
    asked: () => fetch.mock.calls.map(([path]) => new URL(path, "http://localhost").searchParams.get("from")),
    serve: () => fetch.mockImplementation(async () => Response.json(answer)),
  };
}

const frames = (n: number) => new Promise<void>((done) => requestAnimationFrame(() => (n > 1 ? void frames(n - 1).then(done) : done())));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("the field map asks for the stretch the coach is paused on again when told to, and never by itself", async () => {
  const { props, asked, serve } = paused({ field: FIELDS.wfdf, frames: [], flights: [], opponentsMarked: false });
  render(createElement(FieldMap, { ...props, roster: [], version: "1" }));
  const again = await screen.findByRole("button", { name: "Try again" });
  await frames(10);
  expect(asked()).toEqual(["40", "60"]);
  serve();
  fireEvent.click(again);
  await screen.findByRole("img");
  expect(screen.queryByText(/Could not load/)).toBeNull();
  expect(asked()).toEqual(["40", "60", "40", "60"]);
});

it("the follow view does too", async () => {
  const { props, asked, serve } = paused({ players: [], tracks: {}, frames: [] });
  const getStage = () => null;
  render(createElement(MainFollow, { ...props, playerId: "joel", name: "Joel", getStage, version: 1 }));
  const again = await screen.findByRole("button", { name: "Try again" });
  await frames(10);
  expect(asked()).toEqual(["39", "59"]);
  serve();
  fireEvent.click(again);
  await screen.findByText("Joel is not in this shot");
  expect(screen.queryByRole("button")).toBeNull();
  expect(asked()).toEqual(["39", "59", "39", "59"]);
});
