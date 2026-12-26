import { describe, expect, it } from "vitest";
import type { MonatsVorpruefung } from "../server/modules/auswertungen/index.ts";
import { formatDate } from "./format.ts";
import { erledigtes, ohneOffenes, voranmeldungOffen, voranmeldungText } from "./vorpruefung-text.ts";

const APRIL: MonatsVorpruefung = {
  monat: { year: 2026, month: 4 },
  zeitraum: { von: "2026-04-01", bis: "2026-04-30" },
  stand: "vorbei",
  hinweise: [],
  bankAktuell: true,
  voranmeldung: null,
};
const abgabe = { key: "2026-04", bezeichnung: "April 2026", faellig: "2026-05-11", geaendert: [] };

describe("Monatsansicht der Vorprüfung (#4061)", () => {
  it("vollständig heißt ein Monat nur mit Bankumsätzen bis zu seinem Ende", () => {
    expect(ohneOffenes(APRIL)).toBe("April 2026 ist vollständig.");
    expect(ohneOffenes({ ...APRIL, bankAktuell: false })).toBe("Für April 2026 ist nichts offen. Bankumsätze bis zum Monatsende gibt es in Haben nicht.");
    expect(ohneOffenes({ ...APRIL, stand: "laeuft" })).toBe("April 2026 läuft noch, bisher ist nichts offen.");
  });

  it("einen Haken bekommt nur, wozu es keinen Hinweis gibt, auch keinen zur Kenntnis", () => {
    expect(erledigtes(APRIL)).toHaveLength(4);
    expect(erledigtes({ ...APRIL, bankAktuell: false })).not.toContainEqual(expect.stringContaining("Bankumsätze"));
    expect(erledigtes({ ...APRIL, stand: "laeuft" })[0]).toContain("bis gestern");
    const hinweise = [
      { tone: "info", text: "", link: "/konten", kenntnis: true } as const,
      { tone: "warn", text: "", link: "/dauerbelege" } as const,
      { tone: "warn", text: "", link: "/rechnungen/wiederkehrend" } as const,
    ];
    expect(erledigtes({ ...APRIL, hinweise })).toEqual(["Bankumsätze bis zum Monatsende da und zugeordnet"]);
  });

  it("die Voranmeldung ist offen, überfällig oder nach der Abgabe überholt", () => {
    const text = (stand: "offen" | "ueberfaellig" | "abgegeben", geaendert: string[] = []) => voranmeldungText({ ...abgabe, stand, geaendert });
    expect(text("offen")).toContain(`noch nicht abgegeben, fällig am ${formatDate("2026-05-11")}`);
    expect(text("ueberfaellig")).toContain(`überfällig seit ${formatDate("2026-05-11")}`);
    expect(text("abgegeben", ["Kz 66"])).toContain("passt nicht mehr zu den Buchungen (Kz 66)");
    expect(voranmeldungOffen({ ...abgabe, stand: "abgegeben" })).toBe(false);
    expect(voranmeldungOffen({ ...abgabe, stand: "laeuft" })).toBe(false);
    expect(voranmeldungOffen({ ...abgabe, stand: "abgegeben", geaendert: ["Kz 66"] })).toBe(true);
    const erledigt = (geaendert: string[]) => erledigtes({ ...APRIL, voranmeldung: { ...abgabe, stand: "abgegeben", geaendert } });
    expect(erledigt([])).toContain("Voranmeldung April 2026 abgegeben");
    expect(erledigt(["Kz 66"])).not.toContain("Voranmeldung April 2026 abgegeben");
  });
});
