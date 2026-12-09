// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import * as React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { NumberInput } from "./number-input";

afterEach(cleanup);

function Interval() {
  const [minutes, setMinutes] = React.useState(30);
  return (
    <>
      <NumberInput aria-label="Intervall" value={minutes} onValueChange={(value) => setMinutes(Math.max(1, value))} />
      <output>{minutes}</output>
    </>
  );
}

it("lässt sich leeren und neu füllen, begrenzt aber den gespeicherten Wert", async () => {
  const user = userEvent.setup();
  render(<Interval />);
  const field = screen.getByLabelText("Intervall");

  await user.clear(field);
  expect(field).toHaveValue(null);
  await user.type(field, "5");
  expect(field).toHaveValue(5);
  expect(screen.getByRole("status")).toHaveTextContent("5");

  await user.clear(field);
  await user.type(field, "0");
  expect(screen.getByRole("status")).toHaveTextContent("1");
  await user.tab();
  expect(field).toHaveValue(1);
});
