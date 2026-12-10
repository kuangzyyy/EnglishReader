import { describe, expect, it } from "vitest";
import { pageFromHash, pageIds } from "./navigation";

describe("pageFromHash", () => {
  it.each(pageIds)("resolves #%s", (page) => {
    expect(pageFromHash(`#${page}`)).toBe(page);
  });

  it.each(["", "#missing", "#constructor", "reader"])(
    "returns the bookcase for %s",
    (hash) => {
      expect(pageFromHash(hash)).toBe("library");
    },
  );
});
