// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClipEditor } from "./clip-editor";

afterEach(cleanup);

function edit(startSec: number, endSec: number) {
  const onSave = vi.fn();
  render(createElement(ClipEditor, { initial: { startSec, endSec, tag: "coaching", note: "", coachNote: "", playerIds: [] }, roster: [], onSave, onCancel: () => {} }));
  return onSave;
}

describe("ClipEditor", () => {
  it("leaves the clip's times alone when only the note changes", () => {
    // Times come from the video clock with fractions; the boxes show whole seconds.
    const onSave = edit(94.25, 109.9);
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Late" } });
    fireEvent.click(screen.getByText("Save"));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ startSec: 94.25, endSec: 109.9, note: "Late" }));
  });

  it("saves the time typed, and keeps the other", () => {
    const onSave = edit(94.25, 109.9);
    fireEvent.change(screen.getByDisplayValue("1:49"), { target: { value: "1:55" } });
    fireEvent.click(screen.getByText("Save"));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ startSec: 94.25, endSec: 115 }));
  });
});
