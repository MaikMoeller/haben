import { describe, expect, it } from "vitest";
import { monatswahl, vorpruefungMonat } from "./vorpruefung-monat.ts";
import { vorpruefungAdresse, vorpruefungZiel } from "./vorpruefung-ziel.ts";

const APRIL = { year: 2026, month: 4 };
const warn = { tone: "warn", text: "" } as const;

describe("Ziele der Vorprüfung (#4061)", () => {
  it("führen zu den gezählten Einträgen des Zeitraums", () => {
    const zeitraum = { von: "2026-04-01", bis: "2026-04-30" };
    expect(vorpruefungZiel({ ...warn, link: "/bank", bewegung: "abgang" }, APRIL).search).toEqual({ konto: "alle", bewegung: "abgang", ...zeitraum });
    expect(vorpruefungZiel({ ...warn, link: "/belege" }, APRIL).search).toEqual({ status: "unvollstaendig", ...zeitraum });
    expect(vorpruefungZiel({ ...warn, link: "/rechnungen" }, APRIL).search).toEqual({ status: "entwurf", ...zeitraum });
  });

  it("wartende Belege stehen unter „Gebucht“, ein Konto mit Lücke führt ohne Zeitraum zu sich", () => {
    expect(vorpruefungAdresse({ ...warn, link: "/belege", belegFilter: "gebucht" }, APRIL)).toBe("/belege?status=gebucht");
    expect(vorpruefungAdresse({ ...warn, link: "/bank", konto: "k1" }, APRIL)).toBe("/bank?konto=k1");
    expect(vorpruefungAdresse({ ...warn, link: "/konten" }, APRIL)).toBe("/konten");
    expect(vorpruefungAdresse({ ...warn, link: "/konten", sachkonto: "1360" }, APRIL)).toBe("/konten/1360?von=2026-04-01&bis=2026-04-30");
  });

  it("nimmt für ein Quartal alle drei Monate", () => {
    expect(vorpruefungAdresse({ ...warn, link: "/belege" }, { year: 2026, month: 42 })).toBe("/belege?status=unvollstaendig&von=2026-04-01&bis=2026-06-30");
  });
});

describe("Monat der Vorprüfung (#4061)", () => {
  it("ohne Angabe, mit Quartal oder Unsinn der letzte abgelaufene Monat", () => {
    for (const monat of [undefined, "2026-Q1", "x"]) expect(vorpruefungMonat(monat, "2026-01-05")).toEqual({ year: 2025, month: 12 });
    expect(vorpruefungMonat("2026-04", "2026-07-01")).toEqual(APRIL);
  });

  it("blättert nicht über den laufenden Monat hinaus und bietet auch einen alten gezeigten an", () => {
    expect(monatswahl(APRIL, "2026-04-20").vor).toBeNull();
    expect(monatswahl(APRIL, "2026-05-02").vor).toEqual({ label: "Folgemonat Mai 2026", monat: "2026-05" });
    expect(monatswahl({ year: 2020, month: 1 }, "2026-05-02").optionen.at(-1)).toEqual({ value: "2020-01", label: "Januar 2020" });
    expect(monatswahl({ year: 2020, month: 1 }, "2026-05-02").zurueck?.monat).toBe("2019-12");
  });
});
