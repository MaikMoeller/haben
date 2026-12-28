import { describe, expect, it } from "vitest";
import { type Importzeitraum, lueckenlosBis, nenntBeginn } from "./continuity.ts";

const zeitraum = (von: string | null, bis: string, anfang: number | null = null, ende: number | null = null): Importzeitraum => ({
  von,
  vonGenannt: von !== null,
  bis,
  anfang,
  ende,
});
const ohneBeginn = (ersterUmsatz: string, bis: string): Importzeitraum => ({ ...zeitraum(ersterUmsatz, bis), vonGenannt: false });

describe("Bis wohin die Umsätze eines Kontos lückenlos da sind (#4064)", () => {
  const seit = "2026-09-01";

  it.each([
    ["ohne Import", [], null],
    ["ein Import über den ganzen Zeitraum", [zeitraum("2026-08-20", "2026-10-14")], "2026-10-14"],
    ["anschließende und überlappende, in beliebiger Folge", [zeitraum("2026-09-25", "2026-10-14"), zeitraum("2026-08-01", "2026-09-30")], "2026-10-14"],
    ["der nächste beginnt am Tag danach", [zeitraum("2026-08-01", "2026-09-30"), zeitraum("2026-10-01", "2026-10-14")], "2026-10-14"],
    ["ein kurzer Import liegt in einem langen", [zeitraum("2026-08-01", "2026-10-14"), zeitraum("2026-09-02", "2026-09-05")], "2026-10-14"],
    ["der erste beginnt zu spät", [zeitraum("2026-10-10", "2026-10-14")], null],
    ["ein Monat fehlt", [zeitraum("2026-08-01", "2026-08-31"), zeitraum("2026-10-01", "2026-10-14")], "2026-08-31"],
    ["die Lücke liegt davor", [zeitraum("2026-06-01", "2026-06-30"), zeitraum("2026-08-01", "2026-10-14")], "2026-10-14"],
  ])("%s", (_, importe, bis) => {
    expect(lueckenlosBis(importe, seit)).toBe(bis);
  });

  it("übergeht Tage ohne Auszug, wenn die Salden aneinander anschließen", () => {
    const august = zeitraum("2026-08-01", "2026-08-28", 0, 500_00);
    expect(lueckenlosBis([august, zeitraum("2026-09-03", "2026-10-14", 500_00, 700_00)], seit)).toBe("2026-10-14");
    expect(lueckenlosBis([august, zeitraum("2026-09-03", "2026-10-14", 600_00, 700_00)], seit)).toBe("2026-08-28");
  });

  it("prüft bei Dateien ohne Zeitraum und Saldo nur den Beginn der ersten", () => {
    expect(lueckenlosBis([ohneBeginn("2026-08-03", "2026-08-28"), ohneBeginn("2026-09-02", "2026-10-14")], seit)).toBe("2026-10-14");
    expect(lueckenlosBis([ohneBeginn("2026-09-02", "2026-10-14")], seit)).toBeNull();
    expect(["n26-csv", "csv-zuordnung", "ing-csv", "camt053", "fints"].map(nenntBeginn)).toEqual([false, false, true, true, true]);
  });

  it("ein Auszug ohne Umsätze schließt nur an, wenn seine Salden nichts anderes sagen", () => {
    const august = zeitraum("2026-08-01", "2026-08-31", 0, 500_00);
    expect(lueckenlosBis([august, zeitraum(null, "2026-10-14", 500_00, 500_00)], seit)).toBe("2026-10-14");
    expect(lueckenlosBis([august, zeitraum(null, "2026-10-14", 700_00, 700_00)], seit)).toBe("2026-08-31");
    // Mitten in einem anderen Zeitraum oder ganz vor der Rechnung sagt ein anderer Saldo nichts
    expect(lueckenlosBis([zeitraum("2026-08-01", "2026-10-14", 0, 500_00), zeitraum(null, "2026-09-10", 700_00, 700_00)], seit)).toBe("2026-10-14");
    expect(
      lueckenlosBis(
        [zeitraum("2026-06-01", "2026-06-30", 0, 500_00), zeitraum(null, "2026-08-31", 700_00, 700_00), zeitraum("2026-09-01", "2026-10-14")],
        seit,
      ),
    ).toBe("2026-10-14");
  });

  it("ohne genannten Beginn gilt ein Import als anschließend", () => {
    expect(lueckenlosBis([zeitraum(null, "2026-10-14")], seit)).toBe("2026-10-14");
    expect(lueckenlosBis([zeitraum("2026-08-01", "2026-08-31"), zeitraum(null, "2026-10-14")], seit)).toBe("2026-10-14");
  });
});
