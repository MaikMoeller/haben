import { describe, expect, it } from "vitest";
import { vorgaengerEnde } from "./kontoauszug.ts";

/* Review #3751: „unmittelbar davor endend“ heißt nicht „irgendwann danach endend“ (docs/bank-kontoauszuege.md) */
describe("Review #3751: Vorgänger eines Kontoauszugs", () => {
  it("nimmt den Januar, nicht einen Jahresauszug, der erst nach dem Februar endet", () => {
    const liste = [
      { id: "jan", periodFrom: "2026-01-01", periodTo: "2026-01-31", closingBalance: 100, cancelledAt: null },
      { id: "jahr", periodFrom: "2026-01-01", periodTo: "2026-12-31", closingBalance: 999, cancelledAt: null },
    ];
    expect(vorgaengerEnde(liste, { id: null, periodFrom: "2026-02-01" })).toBe(100);
  });
});
