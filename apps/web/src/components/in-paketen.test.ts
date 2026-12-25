import { describe, expect, it } from "vitest";
import { inPaketen, JE_AUFRUF } from "./in-paketen.ts";

describe("inPaketen", () => {
  it("teilt 450 wartende Einträge auf drei Aufrufe zu höchstens 200 auf, das Ergebnis in der Reihenfolge der Einträge", async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `id-${i}`);
    const aufrufe: string[][] = [];
    const ergebnis = await inPaketen(ids, async (teil) => {
      aufrufe.push(teil);
      return teil.map((id) => ({ id }));
    });
    expect(aufrufe.map((a) => a.length)).toEqual([JE_AUFRUF, JE_AUFRUF, 50]);
    expect(ergebnis.map((e) => e.id)).toEqual(ids);
  });

  it("ohne Einträge kein Aufruf", async () => {
    let aufrufe = 0;
    expect(await inPaketen([], async () => [++aufrufe])).toEqual([]);
    expect(aufrufe).toBe(0);
  });

  const tausend = Array.from({ length: 1000 }, (_, i) => i);

  it("hält nach dem laufenden Paket an, wenn `nachPaket` false liefert, und gibt zurück, was fertig ist (#2638)", async () => {
    const aufrufe: number[] = [];
    const nummern = await inPaketen(
      tausend,
      async (teil) => {
        aufrufe.push(teil.length);
        return teil;
      },
      5,
      () => aufrufe.length < 3,
    );
    expect(aufrufe).toEqual([5, 5, 5]);
    expect(nummern).toEqual(tausend.slice(0, 15));
  });

  it("meldet jedes fertige Paket, auch wenn ein späteres scheitert (#2638)", async () => {
    const fertig: number[] = [];
    const lauf = inPaketen(
      tausend,
      async (teil) => {
        if (teil[0] === 500) throw new Error("Verbindung weg");
        return teil;
      },
      100,
      (teil) => {
        fertig.push(...teil);
        return true;
      },
    );
    await expect(lauf).rejects.toThrow("Verbindung weg");
    expect(fertig).toEqual(tausend.slice(0, 500));
  });
});
