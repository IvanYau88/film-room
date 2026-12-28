// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { FilmHeader } from "./film-header";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
afterEach(cleanup);

it("drops what was typed when the edit is cancelled, so a later save cannot pick it up", () => {
  const film = { id: "f1", title: "Regionals", youtubeId: "aaaaaaaaaaa", filmedOn: "2026-10-04", durationSec: 600 };
  render(createElement(FilmHeader, { film, teams: ["Colorado"], onChange: () => {} }));
  fireEvent.click(screen.getByText("Edit film"));
  fireEvent.change(screen.getByLabelText("Film title"), { target: { value: "Wrong film" } });
  fireEvent.click(screen.getByLabelText("Colorado"));
  fireEvent.click(screen.getByText("Cancel"));
  fireEvent.click(screen.getByText("Edit film"));
  expect(screen.getByLabelText("Film title")).toHaveProperty("value", "Regionals");
  expect(screen.getByLabelText("Colorado")).toHaveProperty("checked", false);
});
