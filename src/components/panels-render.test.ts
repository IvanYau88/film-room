import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { resolveThrows } from "@/tracking/throws";
import { lineGrid, shotResult, type NamedMetrics } from "@/tracking/workload";
import { ThrowsPanel } from "./throws-panel";
import { CutsPanel, cutSummary, timingLabel } from "./cuts-panel";
import { SectionsPanel } from "./sections-panel";
import { FindRow } from "./find-all";
import { TrackIdentify } from "./track-identify";
import { LinesTable, WorkloadPanel } from "./workload-panel";

/** The panels' markup for real inputs, so a render error or a missing piece shows without a browser. */

const metrics = (playerId: string, distanceM: number): NamedMetrics => ({
  trackId: 1,
  team: null,
  distanceM,
  topSpeedMs: 5,
  mappedSec: 40,
  coarseSec: 0,
  jumps: 0,
  fastRuns: 1,
  playerId,
});

const noop = () => {};

describe("Lines", () => {
  it("shows each player's distance in the points they played and a dot where they sat", () => {
    const a = { n: 1, start: 0, end: 60 };
    const b = { n: 2, start: 80, end: 140 };
    const results = [
      shotResult(a, [{ mappedShare: 1, seconds: 60, players: [metrics("joel", 210.4), metrics("rory", 150)] }]),
      shotResult(b, [{ mappedShare: 1, seconds: 60, players: [metrics("joel", 120)] }]),
    ];
    const html = renderToStaticMarkup(
      createElement(LinesTable, { lines: lineGrid(results, new Set([1, 2])), names: new Map([["joel", "Joel"], ["rory", "Rory"]]), onGo: noop }),
    );
    expect(html).toContain("Joel");
    // In yards by default (210.4 m is 230 yd, 120 m is 131 yd, 150 m is 164 yd).
    expect(html).toContain("(yd)");
    expect(html).toMatch(/Joel<\/td><td[^>]*>230<\/td><td[^>]*>131<\/td><td[^>]*>2<\/td>/);
    expect(html).toMatch(/Rory<\/td><td[^>]*>164<\/td><td[^>]*>·<\/td><td[^>]*>1<\/td>/);
  });
});

describe("Throws panel", () => {
  const flight = (id: number, t0: number, t1: number, thrower: number, receiver: number) => ({
    flight_id: id,
    first_t: t0,
    last_t: t1,
    points: [
      { t: t0, xy: [0.2, 0.5] as [number, number] },
      { t: t1, xy: [0.6, 0.5] as [number, number] },
    ],
    speed: 0.3,
    thrower_track_id: thrower,
    receiver_track_id: receiver,
    estimate: true as const,
  });
  const labels = [
    { id: "a", trackId: 12, playerId: "joel", startT: 0, endT: 30 },
    { id: "b", trackId: 9, playerId: "nolan", startT: 0, endT: 30 },
    { id: "c", trackId: 14, playerId: "rory", startT: 0, endT: 30 },
  ];
  const roster = [
    { id: "joel", slug: "joel", name: "Joel" },
    { id: "nolan", slug: "nolan", name: "Nolan" },
    { id: "rory", slug: "rory", name: "Rory" },
  ];
  const render = (receiverPicks: Record<string, string | null> = {}, named = labels, canNameBoxes = true) =>
    renderToStaticMarkup(
      createElement(ThrowsPanel, {
        throws: resolveThrows([flight(1, 5.9, 7.3, 12, 9), flight(2, 10, 11, 14, 9)], 0, named, {}, [], receiverPicks),
        drafted: [],
        roster,
        busy: false,
        canNameBoxes,
        onGo: noop,
        onPlay: noop,
        onDraft: noop,
        onPickThrower: noop,
        onPickReceiver: noop,
      }),
    );

  it("offers the next thrower as the receiver, with the roster to choose from", () => {
    const html = render();
    expect(html).toContain("Rory threw next, so probably caught it.");
    expect(html).toContain("Rory?</button>");
    expect(html).toContain("Nobody (incomplete)");
  });

  it("stops offering once the coach has set the receiver, and shows an incomplete throw", () => {
    expect(render({ "1": "nolan" })).not.toContain("threw next");
    const html = render({ "1": null });
    expect(html).not.toContain("threw next");
    expect(html).toContain("incomplete</span>");
  });

  it("tells an admin to name the boxes and offers the lists; a coach only reads the throws", () => {
    const admin = render({}, []);
    expect(admin).toContain("Name the players");
    expect(admin).toContain("unnamed player");
    expect(admin).not.toMatch(/track \d/i);
    const coach = render({}, [], false);
    expect(coach).not.toContain("Name the players");
    expect(coach).not.toContain("click a box");
    expect(coach).not.toMatch(/track \d/);
    expect(coach).toContain("Players not named yet");
    expect(coach).not.toContain("Thrown by");
    expect(coach).not.toContain("Caught by");
    expect(coach).toContain("unnamed player");
  });
});

describe("naming panel and workload shots", () => {
  const roster = [
    { id: "c", name: "Cormac", slug: "cormac" },
    { id: "a", name: "Aspen", slug: "aspen" },
    { id: "b", name: "bart", slug: "bart" },
  ] as never[];

  it("lists the roster in alphabetical order, with a name filter and Swap here on a named track", () => {
    const html = renderToStaticMarkup(
      createElement(TrackIdentify, {
        filmId: "f1",
        box: { trackId: 7, box: [0, 0, 0.1, 0.1], playerId: "a" } as never,
        atSec: 65,
        roster,
        clip: null,
        busy: false,
        onAssign: noop,
        onFindAll: noop,
        onHide: noop,
        onOpponent: noop,
        onCancel: noop,
      }),
    );
    expect(html).toContain('aria-label="Filter the roster"');
    // Alphabetical whatever the roster's own order, ignoring case, so a name never moves between boxes.
    expect(html.indexOf(">Aspen<")).toBeLessThan(html.indexOf(">bart<"));
    expect(html.indexOf(">bart<")).toBeLessThan(html.indexOf(">Cormac<"));
    expect(html).toContain("Swap here");
    // A named track is ours: no Opponent button.
    expect(html).not.toContain(">Opponent<");
  });

  it("offers Opponent on an unnamed track and the undo on a marked one", () => {
    const panel = (opponent: boolean) =>
      renderToStaticMarkup(
        createElement(TrackIdentify, {
          filmId: "f1",
          box: { trackId: 8, box: [0, 0, 0.1, 0.1], playerId: null, suggestion: null, opponent } as never,
          atSec: 65,
          roster,
          clip: null,
          busy: false,
          onAssign: noop,
          onFindAll: noop,
          onHide: noop,
          onOpponent: noop,
          onCancel: noop,
        }),
      );
    expect(panel(false)).toContain(">Opponent<");
    expect(panel(false)).not.toContain("Not an opponent");
    expect(panel(true)).toMatch(/<h2[^>]*>Opponent </);
    expect(panel(true)).not.toMatch(/track \d/i);
    expect(panel(true)).toContain("Not an opponent");
    expect(panel(true)).not.toContain(">Opponent<");
  });

  it("marks which workload shots have field lines", () => {
    const html = renderToStaticMarkup(
      createElement(WorkloadPanel, {
        filmId: "f",
        shots: [
          { n: 1, start: 0, end: 60 },
          { n: 2, start: 60, end: 120 },
        ],
        roster,
        anchored: true,
        anchorTimes: [10],
        admin: true,
        onGo: noop,
      }),
    );
    expect(html).toContain("1 of 2 shots have field lines");
    expect(html.match(/>field mapped</g)).toHaveLength(1);
    expect(html.match(/>no field</g)).toHaveLength(1);
  });

  it("points only an admin to the Field tab", () => {
    const html = (admin: boolean, anchored: boolean) =>
      renderToStaticMarkup(
        createElement(WorkloadPanel, {
          filmId: "f",
          shots: [{ n: 1, start: 0, end: 60 }],
          roster,
          anchored,
          admin,
          onGo: noop,
        }),
      );
    expect(html(true, false)).toContain("Map the field first (Field tab)");
    expect(html(false, false)).toContain("until an admin maps the field");
    for (const anchored of [true, false]) expect(html(false, anchored)).not.toContain("Field tab");
  });
});

describe("Find all rows", () => {
  it("offer Someone else from the rest of the roster, and Yes to here below the first row", () => {
    const row = (upTo: boolean) =>
      renderToStaticMarkup(
        createElement(FindRow, {
          c: { trackId: 9, firstT: 10, lastT: 20, score: 0.7, likely: true, via: "looks", conflictsWith: null },
          filmId: "f",
          runId: "r",
          busy: false,
          others: [{ id: "b", name: "Bart", slug: "bart" }] as never[],
          onShow: noop,
          onAnswer: async () => {},
          onElse: noop,
          onUpTo: upTo ? noop : undefined,
          upToCount: 3,
        }),
      );
    expect(row(true)).toContain("Someone else");
    expect(row(true)).toContain(">Bart<");
    expect(row(true)).toContain("Yes to here (3)");
    expect(row(false)).not.toContain("Yes to here");
  });
});

describe("cuts panel", () => {
  it("sums a cut up in speed, distance and room made, in US units or metric", () => {
    const c = { trackId: 1, startT: 0, peakT: 1, endT: 2, peakSpeedMs: 7, distanceM: 12.4, from: [0, 0], to: [12, 0], separationStartM: 1.2, separationEndM: 6.5 } as never;
    expect(cutSummary(c, "metric")).toBe("25 km/h, 12 m, got 5.3 m from the nearest defender");
    expect(cutSummary({ ...(c as object), separationEndM: null } as never, "metric")).toBe("25 km/h, 12 m");
    expect(cutSummary(c)).toBe("16 mph, 14 yd, got 5.8 yd from the nearest defender");
  });
  it("says whether a cut was on time, late or early", () => {
    const timing = (grade: string, bestShiftSec: number) => ({ timing: { grade, bestShiftSec, score: -0.2, markerTrackId: 2 } }) as never;
    expect(timingLabel({ timing: null })).toBeNull();
    expect(timingLabel(timing("on-time", 0))).toBe("on time");
    expect(timingLabel(timing("late", -0.4))).toBe("late: 0.4 s sooner was more open");
    expect(timingLabel(timing("early", 0.6))).toBe("early: 0.6 s later was more open");
  });

  it("asks for a shot before looking", () => {
    const html = renderToStaticMarkup(createElement(CutsPanel, { filmId: "f", shot: null, names: new Map(), onGo: noop, onDraft: async () => {} }));
    expect(html).toContain("Play a shot to look for cuts");
  });
});

describe("practice sections", () => {
  const sections = [
    { startSec: 0, endSec: 60, kind: "zone" as const },
    { startSec: 60, endSec: 120, kind: "break" as const },
  ];

  it("lists the film's sections with a way to start a new one", () => {
    const html = renderToStaticMarkup(
      createElement(SectionsPanel, { sections, nowSec: 30, durationSec: 120, busy: false, onSave: async () => {}, onGo: noop }),
    );
    expect(html).toContain("Zone, Break");
    expect(html).toContain("Start here (0:30)");
  });

  it("shows each workload shot's section and leaves breaks unticked", () => {
    const html = renderToStaticMarkup(
      createElement(WorkloadPanel, {
        filmId: "f",
        shots: [
          { n: 1, start: 0, end: 60 },
          { n: 2, start: 60, end: 120 },
        ],
        roster: [],
        anchored: false,
        sections,
        admin: true,
        onGo: noop,
      }),
    );
    expect(html).toContain(">Zone<");
    expect(html).toContain(">Break<");
    expect(html.match(/checked=""/g)).toHaveLength(1);
  });
});
