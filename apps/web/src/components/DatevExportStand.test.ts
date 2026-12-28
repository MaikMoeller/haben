import { describe, expect, it } from "vitest";
import type { DatevStand } from "../server/modules/auswertungen/index.ts";
import { dazugekommenText, exportText } from "./DatevExportStand.tsx";

const stand = (werte: Partial<DatevStand> = {}): DatevStand => ({
  am: new Date("2026-02-05T13:03:00Z"),
  person: "Max Mustermann",
  von: "2026-01-01",
  bis: "2026-01-31",
  ganz: true,
  neu: 0,
  stornos: 0,
  buchungen: [],
  ...werte,
});

describe("Stand unter dem DATEV-Export (#4056)", () => {
  const letzter = "Buchungsstapel zuletzt exportiert am 05.02.2026, 14:03 Uhr von Max Mustermann";

  it("nennt Zeitpunkt, Person und Zeitraum des letzten Exports und was seitdem dazukam", () => {
    expect(exportText(null)).toBe("Für diesen Zeitraum ist noch kein DATEV-Export festgehalten.");
    expect(exportText(stand())).toBe(`${letzter}, mit den Buchungen vom 01.01.2026 bis 31.01.2026. Seitdem hat sich nichts geändert.`);
    expect(exportText(stand({ neu: 1, stornos: 1 }))).toBe(`${letzter}, mit den Buchungen vom 01.01.2026 bis 31.01.2026. Seitdem 1 neue Buchung und 1 Storno.`);
    expect(exportText(stand({ person: null }))).toMatch(/14:03 Uhr, mit den Buchungen/);
  });

  it("sagt, wenn der letzte Export nur einen Teil des gewählten Zeitraums enthält", () => {
    const jahr = stand({ ganz: false, von: "2026-02-01", bis: "2026-02-28" });
    expect(exportText(jahr)).toBe(
      `${letzter}, nur mit den Buchungen vom 01.02.2026 bis 28.02.2026. In bereits exportierte Zeiträume wurde nichts nachgebucht.`,
    );
    expect(exportText({ ...jahr, neu: 1 })).toBe(
      `${letzter}, nur mit den Buchungen vom 01.02.2026 bis 28.02.2026. In bereits exportierte Zeiträume nachgebucht: 1 neue Buchung.`,
    );
  });

  it.each([
    [1, 1, "1 neue Buchung und 1 Storno"],
    [3, 0, "3 neue Buchungen"],
    [0, 2, "2 Stornos"],
    [0, 0, ""],
  ])("%i neue und %i Stornos: „%s“", (neu, stornos, text) => expect(dazugekommenText({ neu, stornos })).toBe(text));
});
