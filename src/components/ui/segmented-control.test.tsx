// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as React from "react";
import { afterEach, expect, it } from "vitest";
import { SegmentedControl } from "./segmented-control";

const OPTIONS = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" },
  { value: "c", label: "Gamma" },
] as const;

function Harness({ initial = "a" }: { initial?: string }) {
  const [value, setValue] = React.useState(initial);
  return <SegmentedControl ariaLabel="Auswahl" value={value} onChange={setValue} options={OPTIONS} />;
}

afterEach(cleanup);

it("puts only the selected option in the tab order", () => {
  render(<Harness initial="b" />);
  expect(screen.getByRole("radio", { name: "Beta" })).toHaveAttribute("tabindex", "0");
  expect(screen.getByRole("radio", { name: "Alpha" })).toHaveAttribute("tabindex", "-1");
  expect(screen.getByRole("radio", { name: "Gamma" })).toHaveAttribute("tabindex", "-1");
});

it("moves and selects with the arrow keys, wraps around and jumps with Home and End", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  screen.getByRole("radio", { name: "Alpha" }).focus();

  await user.keyboard("{ArrowRight}");
  expect(screen.getByRole("radio", { name: "Beta" })).toBeChecked();
  expect(screen.getByRole("radio", { name: "Beta" })).toHaveFocus();

  await user.keyboard("{ArrowDown}{ArrowRight}");
  expect(screen.getByRole("radio", { name: "Alpha" })).toBeChecked();

  await user.keyboard("{ArrowLeft}");
  expect(screen.getByRole("radio", { name: "Gamma" })).toBeChecked();

  await user.keyboard("{Home}");
  expect(screen.getByRole("radio", { name: "Alpha" })).toHaveFocus();
  await user.keyboard("{End}");
  expect(screen.getByRole("radio", { name: "Gamma" })).toBeChecked();
});

it("keeps the group reachable when no option matches the value", () => {
  render(<Harness initial="none" />);
  expect(screen.getByRole("radio", { name: "Alpha" })).toHaveAttribute("tabindex", "0");
});

it("zeigt Farbpunkte und lässt sich sperren", () => {
  render(
    <SegmentedControl
      ariaLabel="Farbe"
      compact
      disabled
      value="a"
      onChange={() => {}}
      options={[{ value: "a", label: "Rot", swatch: "#f00" }, { value: "b", label: "Blau", swatch: "#00f" }]}
    />,
  );
  const group = screen.getByRole("radiogroup", { name: "Farbe" });
  expect(group).toHaveAttribute("aria-disabled", "true");
  for (const radio of screen.getAllByRole("radio")) expect(radio).toBeDisabled();
  expect(screen.getByRole("radio", { name: "Rot" }).querySelector("span")).toHaveStyle({ backgroundColor: "#f00" });
});
