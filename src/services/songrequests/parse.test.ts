import { describe, expect, it } from "vitest";
import { parseYouTubeVideoId } from "./parse";

const ID = "dQw4w9WgXcQ"; // 11 Zeichen — reines Testvektor-Muster, keine Empfehlung.

describe("parseYouTubeVideoId (§16 !sr)", () => {
  it("rohe 11-Zeichen-ID", () => {
    expect(parseYouTubeVideoId(ID)).toBe(ID);
    expect(parseYouTubeVideoId(`  ${ID}  `)).toBe(ID);
  });

  it("youtu.be-Links (mit Pfad/Params)", () => {
    expect(parseYouTubeVideoId(`https://youtu.be/${ID}`)).toBe(ID);
    expect(parseYouTubeVideoId(`https://youtu.be/${ID}?si=abc`)).toBe(ID);
  });

  it("watch?v= Links (http/https/ohne Scheme)", () => {
    expect(parseYouTubeVideoId(`https://www.youtube.com/watch?v=${ID}`)).toBe(ID);
    expect(parseYouTubeVideoId(`http://youtube.com/watch?v=${ID}&t=42`)).toBe(ID);
    expect(parseYouTubeVideoId(`youtube.com/watch?v=${ID}`)).toBe(ID);
  });

  it("embed/shorts/live/v-Pfade", () => {
    expect(parseYouTubeVideoId(`https://www.youtube.com/embed/${ID}`)).toBe(ID);
    expect(parseYouTubeVideoId(`https://youtube.com/shorts/${ID}`)).toBe(ID);
    expect(parseYouTubeVideoId(`https://m.youtube.com/live/${ID}`)).toBe(ID);
    expect(parseYouTubeVideoId(`https://music.youtube.com/watch?v=${ID}`)).toBe(ID);
  });

  it("Nicht-YouTube und Unsinn → null (kein Scheintreffer)", () => {
    expect(parseYouTubeVideoId("")).toBeNull();
    expect(parseYouTubeVideoId("   ")).toBeNull();
    expect(parseYouTubeVideoId("https://vimeo.com/12345")).toBeNull();
    expect(parseYouTubeVideoId("https://youtu.be/short")).toBeNull();
    expect(parseYouTubeVideoId("https://youtube.com/watch")).toBeNull();
    expect(parseYouTubeVideoId("https://youtube.com/playlist?list=PL123")).toBeNull();
    expect(parseYouTubeVideoId("https://evil.example/watch?v=" + ID)).toBeNull();
    expect(parseYouTubeVideoId("not a url at all")).toBeNull();
  });

  it("zu lange Segmente werden NICHT per Trunkierung akzeptiert (Audit-Fix)", () => {
    // Früher: slice(0,11) machte „dQw4w9WgXcQEXTRA" fälschlich zur gültigen ID.
    expect(parseYouTubeVideoId(`https://youtu.be/${ID}EXTRA`)).toBeNull();
    expect(parseYouTubeVideoId(`https://youtube.com/shorts/${ID}EXTRA`)).toBeNull();
    expect(parseYouTubeVideoId(`${ID}EXTRA`)).toBeNull();
  });
});
