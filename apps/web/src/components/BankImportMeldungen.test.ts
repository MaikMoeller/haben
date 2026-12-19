import { describe, expect, it, vi } from "vitest";
import { importMessages } from "./BankImportMeldungen.tsx";

vi.mock("./BankCsvZuordnung.tsx", () => ({ BankCsvZuordnung: () => null }));

const importe = {
  filename: "auszug.csv",
  accountId: "zielkonto",
  accountName: "Musterkonto",
  added: 2,
  skipped: 3,
  periodFrom: null,
  periodTo: null,
  warnings: [],
  gap: null,
  quelle: null,
};

describe("Meldungen für beim Dateiimport ausgelassene Abrufumsätze", () => {
  it("nennt echte Dubletten getrennt und bindet die Ausnahme an dieselbe Datei und dasselbe Konto", () => {
    const auszug = new File(["Testdaten"], importe.filename);
    const meldungen = importMessages(
      {
        ...importe,
        mitZuordnung: true,
        zuordnungGespeichert: true,
        abrufAusgelassen: {
          anzahl: 4,
          von: "2026-04-04",
          bis: "2026-04-09",
          stichtag: "2026-04-03",
          zuordnungBestaetigung: `2:${"a".repeat(64)}`,
        },
      },
      auszug,
    );
    expect(meldungen).toMatchObject([
      { tone: "ok", text: "auszug.csv: 2 neue Umsätze für Musterkonto, 3 schon vorhanden. Spaltenzuordnung für Musterkonto gespeichert." },
      {
        tone: "info",
        text: "auszug.csv: 4 Umsätze vom 04.04.2026 bis 09.04.2026 für Musterkonto nicht importiert. Ab 03.04.2026 liefert der Abruf die Umsätze.",
      },
    ]);
    expect(meldungen[1]?.abrufAusnahme?.file).toBe(auszug);
    expect(meldungen[1]?.abrufAusnahme?.accountId).toBe("zielkonto");
    expect(meldungen[1]?.abrufAusnahme?.zuordnungBestaetigung).toBe(`2:${"a".repeat(64)}`);
  });

  it("bietet ohne betroffene Zeilen keine Ausnahme an", () => {
    expect(importMessages(importe, new File(["Testdaten"], importe.filename))).toHaveLength(1);
  });
});

describe("Meldung für Zeilen bis zum letzten Umsatz von Hand (#1867)", () => {
  it("nennt Anzahl, Zeitraum und den letzten Tag von Hand, ohne Ausnahme anzubieten", () => {
    const meldungen = importMessages({ ...importe, vonHandAusgelassen: { anzahl: 1, von: "2026-04-02", bis: "2026-04-02", letzterEintrag: "2026-04-05" } });
    expect(meldungen[1]).toEqual({
      tone: "info",
      text: "auszug.csv: 1 Umsatz vom 02.04.2026 für Musterkonto nicht importiert. Bis 05.04.2026 hast du die Umsätze von Hand eingetragen.",
    });
  });
});

describe("Meldung für Zeilen nach dem letzten Tag eines stillgelegten Kontos (#2899)", () => {
  it("nennt Anzahl, Zeitraum und den letzten Tag des Kontos", () => {
    const meldungen = importMessages({ ...importe, stilllegungAusgelassen: { anzahl: 2, von: "2026-10-03", bis: "2026-10-09", closedOn: "2026-10-02" } });
    expect(meldungen).toContainEqual({
      tone: "info",
      text: "auszug.csv: 2 Umsätze vom 03.10.2026 bis 09.10.2026 für Musterkonto nicht importiert. Das Konto ist seit dem 02.10.2026 stillgelegt.",
    });
  });
});
