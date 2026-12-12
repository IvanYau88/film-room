import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OverlayBox } from "@/tracking/types";
import { OutlineLayer } from "./outline-layer";

const oval = btoa(
  String.fromCharCode(
    ...Array.from({ length: 32 }, (_, k) => {
      const a = (k / 32) * 2 * Math.PI;
      return [Math.round(127.5 + 127.5 * Math.sin(a)), Math.round(127.5 - 127.5 * Math.cos(a))];
    }).flat(),
  ),
);

const box = (trackId: number, extra: Partial<OverlayBox> = {}): OverlayBox => ({
  trackId,
  box: [0.1 * trackId, 0.2, 0.05, 0.15],
  interp: false,
  playerId: null,
  suggestion: null,
  team: null,
  opponent: false,
  outline: oval,
  ...extra,
});

const render = (boxes: OverlayBox[], selectedTrack: number | null = null) =>
  renderToStaticMarkup(createElement(OutlineLayer, { boxes, names: new Map([["joel", "Joel"]]), selectedTrack }));

describe("OutlineLayer", () => {
  it("draws each person as a smooth closed outline in the overlay's colours", () => {
    const html = render([box(1, { playerId: "joel" }), box(2), box(3, { opponent: true })]);
    expect(html).toContain("data-outlines");
    expect(html.match(/<path /g)).toHaveLength(3);
    // Curves, not corners: one Bézier per point, closed.
    const d = html.match(/ d="([^"]*)"/)![1]!;
    expect(d.startsWith("M") && d.endsWith("Z")).toBe(true);
    expect(d.split("C")).toHaveLength(33);
    expect(html).toContain("stroke-primary");
    expect(html).toContain("stroke-white/85");
    expect(html).toContain("stroke-white/35");
  });

  it("rings the selected person, and leaves people without an outline to their box", () => {
    const html = render([box(1), box(2, { outline: undefined })], 1);
    expect(html.match(/data-track=/g)).toHaveLength(1);
    expect(html).toContain('stroke-width="6"');
    expect(render([box(2, { outline: undefined })])).toBe("");
  });
});
