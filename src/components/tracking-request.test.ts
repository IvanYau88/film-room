import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TrackingRequest } from "./tracking-request";

function trackButtonDisabled(disabled: boolean): boolean {
  const html = renderToStaticMarkup(
    createElement(TrackingRequest, {
      filmId: "film-1",
      hasRun: false,
      disabled,
      state: { request: null, helperOnline: true },
      problem: null,
      onState: () => {},
      onDelivered: () => {},
    }),
  );
  const button = html.match(/<button([^>]*)>Track this film<\/button>/)![1]!;
  return / disabled=""/.test(button);
}

describe("TrackingRequest", () => {
  it("cannot queue a request while the panel is busy with a browser upload", () => {
    expect(trackButtonDisabled(true)).toBe(true);
    expect(trackButtonDisabled(false)).toBe(false);
  });
});
