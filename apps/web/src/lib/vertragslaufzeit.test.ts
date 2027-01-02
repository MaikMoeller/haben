import { describe, expect, it } from "vitest";
import { LEERE_LAUFZEIT, laufzeitErgebnis, laufzeitErrors, laufzeitKurz, laufzeitState, laufzeitWerte, letzteRechnungHinweis } from "./vertragslaufzeit.ts";

/* Abschnitt „Laufzeit und Kündigung“ in Dauerbeleg und wiederkehrender Rechnung (#4050) */
describe("Laufzeit und Kündigung im Formular", () => {
  const software = { minTermEnd: "2027-04-30", renewalMonths: 12, noticePeriod: "P3M" };
  const ohneFehler = { minTermEnd: null, renewalMonths: null, noticePeriod: null };

  it.each([
    ["leer", LEERE_LAUFZEIT],
    ["Monate", software],
    ["Wochen, ohne Verlängerung", { ...software, renewalMonths: null, noticePeriod: "P12W" }],
  ])("gespeicherte Werte kommen unverändert zurück: %s", (_fall, werte) => {
    expect(laufzeitWerte(laufzeitState(werte))).toEqual(werte);
    expect(laufzeitErrors(laufzeitState(werte))).toEqual(ohneFehler);
  });

  it("die Einheit allein ist noch keine Angabe", () => {
    expect(laufzeitWerte({ ...laufzeitState(LEERE_LAUFZEIT), noticeUnit: "W" })).toEqual(LEERE_LAUFZEIT);
  });

  it.each([
    ["Frist ohne Mindestlaufzeit", { minTermEnd: "" }, "minTermEnd", /Mindestlaufzeit fehlt/],
    ["Mindestlaufzeit ohne Frist", { noticeCount: " " }, "noticePeriod", /Kündigungsfrist fehlt/],
    ["Frist als Wort", { noticeCount: "drei" }, "noticePeriod", /zwischen 1 und 99/],
    ["Frist null", { noticeCount: "0" }, "noticePeriod", /zwischen 1 und 99/],
    ["Verlängerung mit Komma", { renewalMonths: "1,5" }, "renewalMonths", /zwischen 1 und 120/],
    ["Verlängerung mit Minus", { renewalMonths: "-1" }, "renewalMonths", /zwischen 1 und 120/],
  ] as const)("meldet am Feld: %s", (_fall, eingabe, feld, meldung) => {
    const v = { ...laufzeitState(software), ...eingabe };
    expect(laufzeitErrors(v)[feld]).toMatch(meldung);
    // Mit Fehler steht weder ein Termin unter den Feldern noch etwas im Kopf des Abschnitts
    expect(laufzeitErgebnis(v, "2026-12-26")).toBeNull();
    expect(laufzeitKurz(v)).toBeUndefined();
  });

  it("nennt Kündigungstag und Vertragsende, auch nach der ersten Verlängerung", () => {
    const v = laufzeitState(software);
    expect(laufzeitKurz(v)).toBe("bis 30.04.2027, Frist 3 Monate");
    expect(laufzeitErgebnis(v, "2027-01-31")).toBe("Letzter Kündigungstag 31.01.2027, Vertragsende 30.04.2027.");
    expect(laufzeitErgebnis(v, "2027-02-01")).toBe("Letzter Kündigungstag 31.01.2028, Vertragsende 30.04.2028.");
  });

  it("ohne Verlängerung sagt es, dass der Tag vorbei ist", () => {
    const v = laufzeitState({ ...software, renewalMonths: null });
    expect(laufzeitErgebnis(v, "2027-02-01")).toMatch(/^Der letzte Kündigungstag ist vorbei\./);
  });
});

describe("Hinweis zur letzten Rechnung nach der Kündigung (#4643)", () => {
  const juni = { bis: "2027-07-15", zeitraum: { from: "2027-06-01", to: "2027-06-30" } };
  const satz = "Die letzte Rechnung am 15.07.2027 gilt für 01.06.2027 bis 30.06.2027";

  it.each([
    ["endet mit dem Vertrag", "2027-06-30", `${satz}.`],
    ["endet nach dem Vertrag", "2027-06-10", `${satz}, der Vertrag endet am 10.06.2027. Prüfe auf dieser Rechnung Zeitraum und Betrag.`],
    [
      "endet vor dem Vertrag",
      "2027-07-10",
      `${satz}, der Vertrag endet am 10.07.2027. Die Tage danach bis zum Vertragsende rechnet die Vorlage nicht mehr ab.`,
    ],
  ])("ihr Zeitraum %s", (_fall, vertragsende, hinweis) => {
    expect(letzteRechnungHinweis(juni, vertragsende)).toBe(hinweis);
  });

  it("ohne weitere Rechnung kein Hinweis", () => {
    expect(letzteRechnungHinweis({ bis: "2027-06-30", zeitraum: null }, "2027-06-30")).toBeNull();
  });
});
