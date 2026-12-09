// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChatGif } from "./chat-gif";

const url = "https://media4.giphy.com/media/a/giphy.gif?cid=1&ct=g";

describe("GIF im Chat", () => {
  afterEach(cleanup);

  it("lädt die Adresse unverändert, mit Titel und ohne Absenderangabe", () => {
    render(<ChatGif url={url} title="Heart Love GIF" />);
    const image = screen.getByRole("img", { name: "Heart Love GIF" });
    expect(image).toHaveAttribute("src", url);
    expect(image).toHaveAttribute("referrerpolicy", "no-referrer");
    // Feste Höhe: Das Nachladen verschiebt den Chat nicht.
    expect(image).toHaveClass("h-32");
  });

  it("zeigt den Titel als Text, wenn das Bild nicht lädt", () => {
    render(<ChatGif url={url} title="Heart Love GIF" />);
    fireEvent.error(screen.getByRole("img"));
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("[Heart Love GIF]")).toBeVisible();
  });
});
