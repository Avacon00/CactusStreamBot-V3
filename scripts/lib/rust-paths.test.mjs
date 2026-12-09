import { describe, expect, it } from "vitest";
import { remapFlags, withRemappedPaths } from "./rust-paths.mjs";

describe("Rust-Bau ohne Pfade der Bauumgebung", () => {
  it("schreibt Home, Cargo, Rustup und das Projekt um, das Besondere zuletzt", () => {
    const flags = remapFlags("/work/app", {}, "/home/dev");
    expect(flags).toEqual([
      "--remap-path-prefix=/home/dev=/home/build",
      "--remap-path-prefix=/home/dev/.rustup=/rustup",
      "--remap-path-prefix=/home/dev/.cargo=/cargo",
      "--remap-path-prefix=/work/app=/build",
    ]);
  });

  it("nimmt abweichende CARGO_HOME und RUSTUP_HOME", () => {
    const flags = remapFlags("/work/app", { CARGO_HOME: "/opt/cargo", RUSTUP_HOME: "/opt/rustup" }, "/home/dev");
    expect(flags).toContain("--remap-path-prefix=/opt/cargo=/cargo");
    expect(flags).toContain("--remap-path-prefix=/opt/rustup=/rustup");
  });

  it("behält vorhandene Flags und trennt sie mit 0x1f, auch bei Leerzeichen im Pfad", () => {
    const env = withRemappedPaths("/work/my app", { RUSTFLAGS: "-C target-cpu=native", PATH: "/bin" }, "/home/dev");
    expect(env.RUSTFLAGS).toBeUndefined();
    expect(env.PATH).toBe("/bin");
    const flags = env.CARGO_ENCODED_RUSTFLAGS.split("\x1f");
    expect(flags.slice(0, 3)).toEqual(["-C", "target-cpu=native", "--remap-path-prefix=/home/dev=/home/build"]);
    expect(flags).toContain("--remap-path-prefix=/work/my app=/build");
  });

  it("hängt an bereits kodierte Flags an", () => {
    const env = withRemappedPaths("/w", { CARGO_ENCODED_RUSTFLAGS: "-C\x1flink-arg=-fuse-ld=lld" }, "/home/dev");
    expect(env.CARGO_ENCODED_RUSTFLAGS.startsWith("-C\x1flink-arg=-fuse-ld=lld\x1f--remap-path-prefix=")).toBe(true);
  });
});
