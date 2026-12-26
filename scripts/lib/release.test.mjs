import { describe, expect, it } from "vitest";
import { buildLatestJson, isReleaseVersion, publishCommand, releaseArtifacts, releaseDownloadUrl, sha256Sums, versionProblems } from "./release.mjs";

describe("versionProblems", () => {
  it("gleiche Versionen sind in Ordnung, Abweichungen werden benannt", () => {
    expect(versionProblems({ package: "3.0.0", cargo: "3.0.0", tauri: "3.0.0" })).toEqual([]);
    const problems = versionProblems({ package: "3.0.0", cargo: "3.0.1", tauri: "3.0.0" });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("cargo=3.0.1");
    expect(versionProblems({ package: "3.0.0", cargo: undefined })).toHaveLength(1);
  });
});

describe("isReleaseVersion", () => {
  it("nur echte Versionen", () => {
    for (const ok of ["3.0.0", "3.0.0-alpha.0", "10.2.13-rc.1"]) expect(isReleaseVersion(ok), ok).toBe(true);
    for (const bad of ["", "3.0", "v3.0.0", "3.0.0+x y", "latest", "3.0.0 "]) expect(isReleaseVersion(bad), bad).toBe(false);
  });
});

describe("releaseArtifacts", () => {
  it("nimmt nur diese Version und Architektur, auch wenn ältere Läufe daneben liegen", () => {
    const names = ["App_2.9.0_amd64.deb", "App_3.0.0_amd64.deb", "App_3.0.0_arm64.deb", "App_13.0.0_amd64.deb", "App_3.0.0_amd64.AppImage", "App_3.0.0_amd64.AppImage.sig"];
    expect(releaseArtifacts(names, "3.0.0", ".deb")).toEqual(["App_3.0.0_amd64.deb"]);
    expect(releaseArtifacts(names, "3.0.0", ".AppImage")).toEqual(["App_3.0.0_amd64.AppImage"]);
    expect(releaseArtifacts(names, "3.0.0", ".AppImage.sig")).toEqual(["App_3.0.0_amd64.AppImage.sig"]);
    expect(releaseArtifacts(names, "3.1.0", ".deb")).toEqual([]);
  });
});

describe("Adressen und Prüfsummen", () => {
  it("Download-Adresse mit Tag v<version> und kodiertem Dateinamen", () => {
    expect(releaseDownloadUrl("3.0.0", "CactusStreamBot_3.0.0_amd64.AppImage")).toBe(
      "https://github.com/Avacon00/CactusStreamBot-V3/releases/download/v3.0.0/CactusStreamBot_3.0.0_amd64.AppImage",
    );
    expect(releaseDownloadUrl("3.0.0", "a b.AppImage")).toContain("a%20b.AppImage");
  });

  it("SHA256SUMS im sha256sum-Format, sortiert, mit Zeilenende", () => {
    const sums = sha256Sums([
      { name: "b.deb", bytes: Buffer.from("b") },
      { name: "a.AppImage", bytes: Buffer.from("a") },
    ]);
    expect(sums).toBe(
      "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb  a.AppImage\n" +
        "3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d  b.deb\n",
    );
  });
});

describe("buildLatestJson", () => {
  const platforms = { "linux-x86_64": { signature: " SIG-TEXT\n", file: "CactusStreamBot_3.0.0_amd64.AppImage" } };

  it("baut das Format des Updaters", () => {
    expect(buildLatestJson({ version: "3.0.0", notes: "Neu", pubDate: "2026-11-22T12:00:00Z", platforms })).toEqual({
      version: "3.0.0",
      notes: "Neu",
      pub_date: "2026-11-22T12:00:00Z",
      platforms: {
        "linux-x86_64": {
          signature: "SIG-TEXT",
          url: "https://github.com/Avacon00/CactusStreamBot-V3/releases/download/v3.0.0/CactusStreamBot_3.0.0_amd64.AppImage",
        },
      },
    });
  });

  it("lehnt fehlende Signatur, leere Plattformen und unbrauchbare Versionen ab", () => {
    const base = { notes: "", pubDate: "2026-11-22T12:00:00Z" };
    expect(() => buildLatestJson({ ...base, version: "3.0.0", platforms: { "linux-x86_64": { signature: "", file: "x" } } })).toThrow(/signature/);
    expect(() => buildLatestJson({ ...base, version: "3.0.0", platforms: {} })).toThrow(/no platforms/);
    expect(() => buildLatestJson({ ...base, version: "latest", platforms })).toThrow(/release version/);
  });
});

describe("publishCommand", () => {
  it("nennt Tag, Ordner und Repo; setzt --latest", () => {
    const cmd = publishCommand("3.0.0", "release/3.0.0");
    expect(cmd).toContain("gh release create v3.0.0 release/3.0.0/*");
    expect(cmd).toContain("--repo Avacon00/CactusStreamBot-V3");
    expect(cmd).toContain("--latest");
  });
});

it("veröffentlicht Alpha-Pakete nicht als stabile Version", () => {
  expect(publishCommand("3.0.0-alpha.8", "dist")).toContain("--prerelease");
});
