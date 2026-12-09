// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { replaceDirectory } from "./replace-dir.mjs";

let root;
let target;
const write = (dir, name, text) => writeFileSync(path.join(dir, name), text);

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "cactus-replace-"));
  target = path.join(root, "3.0.0");
  mkdirSync(target);
  write(target, "latest.json", "old");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("replaceDirectory", () => {
  it("tauscht den ganzen Satz aus und räumt auf", () => {
    replaceDirectory(target, (dir) => write(dir, "SHA256SUMS", "new"));
    expect(readdirSync(target)).toEqual(["SHA256SUMS"]);
    expect(readdirSync(root)).toEqual(["3.0.0"]);
  });

  it("behält den bisherigen Satz, wenn das Schreiben mittendrin scheitert", () => {
    expect(() =>
      replaceDirectory(target, (dir) => {
        write(dir, "latest.json", "half");
        throw new Error("disk full");
      }),
    ).toThrow("disk full");
    expect(readFileSync(path.join(target, "latest.json"), "utf8")).toBe("old");
    expect(readdirSync(root)).toEqual(["3.0.0"]);
  });

  it("holt nach einem abgebrochenen Tausch den letzten vollständigen Satz zurück", () => {
    renameSync(target, `${target}.alt`);
    expect(() => replaceDirectory(target, () => { throw new Error("again"); })).toThrow("again");
    expect(readFileSync(path.join(target, "latest.json"), "utf8")).toBe("old");
    expect(existsSync(`${target}.alt`)).toBe(false);
  });
});
