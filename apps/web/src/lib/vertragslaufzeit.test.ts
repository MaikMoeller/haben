import { describe, expect, it } from "vitest";
import { LEERE_LAUFZEIT, laufzeitErgebnis, laufzeitErrors, laufzeitKurz, laufzeitState, laufzeitWerte } from "./vertragslaufzeit.ts";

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
