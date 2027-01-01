import { expect, it } from "vitest";
import { lookupKey } from "./use-i18n";

it("only reads own translation data without following prototypes or invoking getters", () => {
  const words = Object.create({ inherited: "unexpected" });
  Object.defineProperty(words, "computed", { get() { throw new Error("getter invoked"); } });
  expect(lookupKey({ words }, "words.inherited")).toBeNull();
  expect(lookupKey({ words }, "words.computed")).toBeNull();
  expect(lookupKey({ words: { valid: "OK" } }, "words.valid")).toBe("OK");
});
