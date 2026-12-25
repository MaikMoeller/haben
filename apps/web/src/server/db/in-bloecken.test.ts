import { describe, expect, it } from "vitest";
import { BLOCK, inBloecken } from "./in-bloecken.ts";

describe("inBloecken", () => {
  it.each([0, 1, BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK, 2 * BLOCK + 1])("lädt %i Kennungen je einmal und in ihrer Reihenfolge", async (anzahl) => {
    const ids = Array.from({ length: anzahl }, (_, i) => String(i));
    const groessen: number[] = [];
    const geladen = await inBloecken(ids, async (block) => {
      groessen.push(block.length);
      return block;
    });
    expect(geladen).toEqual(ids);
    expect(groessen).toHaveLength(Math.ceil(anzahl / BLOCK));
    expect(Math.max(0, ...groessen)).toBeLessThanOrEqual(BLOCK);
  });
});
