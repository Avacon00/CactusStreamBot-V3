// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RootErrorBoundary } from "./root-error-boundary";

vi.mock("@/services/diagnostics/client-errors", () => ({ reportClientError: vi.fn() }));

function Bomb(): React.JSX.Element {
  throw new Error("Seitenleiste kaputt");
}

afterEach(cleanup);

describe("RootErrorBoundary", () => {
  it("zeigt statt eines weißen Bildschirms eine Meldung mit Neu-laden-Knopf", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <RootErrorBoundary>
        <Bomb />
      </RootErrorBoundary>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Seitenleiste kaputt");
    expect(screen.getByRole("button")).toBeInTheDocument();
  });

  it("rendert Kinder unverändert, solange nichts fehlschlägt", () => {
    render(
      <RootErrorBoundary>
        <p>alles gut</p>
      </RootErrorBoundary>,
    );
    expect(screen.getByText("alles gut")).toBeInTheDocument();
  });
});
