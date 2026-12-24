// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClipWithFilm } from "@/lib/types";
import { watchedClips } from "./watched-clips";

// The embeds need YouTube; the list around them is what is tested.
vi.mock("./youtube-player", () => ({ YouTubePlayer: () => null }));
vi.mock("./follow-frame", () => ({ FollowFrame: () => createElement("p", null, "Following") }));
const { PlayerClient } = await import("./player-client");

const player = { id: "p1", slug: "joel", name: "Joel" };
const film = { id: "f1", title: "Regionals", youtubeId: "aaaaaaaaaaa", filmedOn: "2026-10-04", durationSec: 600 };
const clip = (id: string, startSec: number): ClipWithFilm => ({
  id, filmId: "f1", film, startSec, endSec: startSec + 8, tag: "coaching", note: `Note ${id}`, coachNote: "", status: "accepted", source: "manual",
  transcript: null, unresolved: [], playerIds: ["p1"], createdAt: "2026-10-05T00:00:00Z", updatedAt: "2026-10-05T00:00:00Z",
});

const show = () =>
  render(createElement(PlayerClient, { player, clips: [clip("a", 10), clip("b", 30)], roster: [player], summary: null, coach: false, followClipIds: ["a"], heading: null }));

/** The clip's "Follow me", in its menu. */
const followMe = async () => {
  fireEvent.keyDown(screen.getAllByRole("button", { name: /^More for clip/ })[0]!, { key: "Enter" });
  await act(async () => void fireEvent.click(await screen.findByRole("menuitem", { name: "Follow me" })));
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  watchedClips.set([]);
});

describe("PlayerClient", () => {
  it("lists the clips as items of a list, so a screen reader counts them", () => {
    const { container } = show();
    const lists = [...container.querySelectorAll("section ul")];
    expect(lists).toHaveLength(1);
    expect([...lists[0]!.children].map((el) => `${el.tagName}#${el.id}`)).toEqual(["LI#clip-a", "LI#clip-b"]);
  });

  it("counts a clip watched through Follow me as watched, once its view is in", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.endsWith("/follow") ? { path: [] } : { strokes: [] })));
    show();
    expect(screen.getByText("0 of 2 watched")).toBeTruthy();
    await followMe();
    await screen.findByText("Following");
    expect(screen.getByText("1 of 2 watched")).toBeTruthy();
  });

  it("leaves a clip new when its follow view could not be loaded", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.endsWith("/follow") ? Response.json({ error: "Not tracked" }, { status: 404 }) : Response.json({ strokes: [] }))));
    show();
    await followMe();
    await screen.findByText(/Could not load your follow view/);
    expect(screen.getByText("0 of 2 watched")).toBeTruthy();
  });
});
