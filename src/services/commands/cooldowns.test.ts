import { expect, it } from "vitest";
import { createCooldowns } from "./cooldowns";

it("verwirft abgelaufene und gelöschte Befehle, behält aktive Sperren", () => {
  const book = createCooldowns();
  book.remember("deleted", "u", 0, 100);
  book.remember("custom", "u", 0, 1);
  book.remember("custom", "v", 900, 1);
  book.remember("builtin:vote", "w", 0, 3);
  book.remember("off", "u", 0, 0);
  expect(book.snapshot("off", "u", 0)).toEqual({});
  expect(book.snapshot("custom", "u", 999)).toEqual({ u: 0 });
  book.prune(1000, new Set(["custom"]));
  expect(book.snapshot("deleted", "u", 1000)).toEqual({});
  expect(book.snapshot("custom", "u", 0)).toEqual({});
  expect(book.snapshot("custom", "v", 1000)).toEqual({ v: 900 });
  expect(book.snapshot("builtin:vote", "w", 1000)).toEqual({ w: 0 });
  expect(book.snapshot("builtin:vote", "w", 3000)).toEqual({});
  expect(book.snapshot("builtin:vote", "w", 0)).toEqual({});
});
