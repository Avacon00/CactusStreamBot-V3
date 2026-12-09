import { describe, expect, it, vi } from "vitest";
import { containsUrl, MAX_LINKS_PER_MESSAGE, shortenLinks, type ShortenFn } from "./shorten-links";

const LONG = "https://www.example.com/a/very/long/path/to/something?with=query&and=more";

/** Ersatz für den Rust-Befehl: antwortet mit `body` oder wirft. */
function respondWith(body: string): ShortenFn & ReturnType<typeof vi.fn> {
  return vi.fn(async (_url: string) => body);
}

describe("shortenLinks", () => {
  it("replaces a long link with the is.gd answer and keeps the rest of the text", async () => {
    const fetcher = respondWith("https://is.gd/abc123");
    const result = await shortenLinks(`schau mal ${LONG} das ist cool`, fetcher);
    expect(result).toEqual({ text: "schau mal https://is.gd/abc123 das ist cool", shortened: 1, failed: 0 });
    // Der Rust-Befehl bekommt genau den Link, nichts sonst aus der Nachricht.
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(LONG);
  });

  it("keeps trailing punctuation outside the link", async () => {
    const result = await shortenLinks(`siehe (${LONG}).`, respondWith("https://is.gd/x1"));
    expect(result.text).toBe("siehe (https://is.gd/x1).");
  });

  it("keeps a closing parenthesis that belongs to the link and strips one that does not", async () => {
    const wiki = "https://de.wikipedia.org/wiki/Kaktus_(Begriff)";
    const fetcher = respondWith("https://is.gd/w1");
    const result = await shortenLinks(`siehe ${wiki} und (${wiki}).`, fetcher);
    expect(vi.mocked(fetcher)).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(wiki);
    expect(result.text).toBe("siehe https://is.gd/w1 und (https://is.gd/w1).");
  });

  it("leaves text without links, short links and is.gd links alone and asks nobody", async () => {
    const fetcher = respondWith("https://is.gd/never");
    for (const text of ["hallo welt", "https://t.co/ab", "https://is.gd/already"]) {
      expect(await shortenLinks(text, fetcher)).toEqual({ text, shortened: 0, failed: 0 });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("keeps the original link and reports a failure when is.gd answers with an error text", async () => {
    const result = await shortenLinks(`link ${LONG}`, respondWith("Error: Sorry, the URL you entered is on our blacklist."));
    expect(result).toEqual({ text: `link ${LONG}`, shortened: 0, failed: 1 });
  });

  it("keeps the original link when the command fails or answers with something else than a short link", async () => {
    const broken: ShortenFn = vi.fn(async () => { throw new Error("offline"); });
    expect((await shortenLinks(LONG, broken)).failed).toBe(1);
    expect((await shortenLinks(LONG, respondWith("https://evil.example/a"))).text).toBe(LONG);
  });

  it("asks at most three different links per message and shortens a repeated link once", async () => {
    const links = Array.from({ length: 5 }, (_, i) => `${LONG}&n=${i}`);
    const fetcher = respondWith("https://is.gd/short");
    const many = await shortenLinks(links.join(" "), fetcher);
    expect(vi.mocked(fetcher)).toHaveBeenCalledTimes(MAX_LINKS_PER_MESSAGE);
    expect(many.shortened).toBe(MAX_LINKS_PER_MESSAGE);
    const same = respondWith("https://is.gd/once");
    await shortenLinks(`${LONG} und nochmal ${LONG}`, same);
    expect(vi.mocked(same)).toHaveBeenCalledTimes(1);
  });

  it("detects links", () => {
    expect(containsUrl("kein link")).toBe(false);
    expect(containsUrl("mit https://example.org drin")).toBe(true);
  });
});
