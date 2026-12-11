import { describe, expect, it } from "vitest";
import { placeDefinition } from "./placement";

describe("definition placement", () => {
  it("opens under the word without covering it and stays inside the right edge", () => {
    const position = placeDefinition([630, 100, 671, 117], 680, 520, 400, 240);
    expect(position.left).toBe(272);
    expect(position.top).toBe(127);
    expect(position.maxHeight).toBe(385);
  });

  it("opens above a low word with a bounded internal reading area", () => {
    const position = placeDefinition([13, 456, 54, 475], 700, 500, 400, 480);
    expect(position.left).toBe(13);
    expect(position.top).toBe(8);
    expect(position.maxHeight).toBe(438);
  });
});
