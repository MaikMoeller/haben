import { describe, expect, it } from "vitest";
import { addDays } from "./holidays.ts";
import { addMonthsAnchored } from "./recurring.ts";
import {
  kuendigungsfristText,
  kuendigungstermin,
  laufzeitFehler,
  letzteRechnungNachKuendigung,
  letzterKuendigungstag,
  naechsterKuendigungstermin,
  type Vertragslaufzeit,
} from "./vertragslaufzeit.ts";

const vertrag = (minTermEnd: string, renewalMonths: number | null, noticePeriod: string): Vertragslaufzeit => ({ minTermEnd, renewalMonths, noticePeriod });

/** Ende der Frist, wenn die Kündigung an `zugang` ankommt, vorwärts nach § 187 Abs. 1 und § 188 Abs. 2 und 3 BGB */
const fristende = (zugang: string, frist: string) => {
  const anzahl = Number(frist.slice(1, -1));
  return frist.endsWith("W") ? addDays(zugang, 7 * anzahl) : addMonthsAnchored(zugang, anzahl, Number(zugang.slice(8, 10)));
};

describe("Letzter Kündigungstag (#4050)", () => {
  it.each([
    // Beispiel aus dem Issue: verlängert sich jeden Mai, drei Monate Frist
    ["2027-04-30", "P3M", "2027-01-31"],
    ["2027-05-31", "P3M", "2027-02-28"],
    ["2028-05-31", "P3M", "2028-02-29"],
    ["2027-02-28", "P1M", "2027-01-31"],
    ["2028-02-29", "P12M", "2027-02-28"],
    // 28.02. im Schaltjahr ist nicht der Monatsletzte
    ["2028-02-28", "P1M", "2028-01-28"],
    ["2027-05-30", "P3M", "2027-02-28"],
    ["2027-05-15", "P3M", "2027-02-15"],
    ["2027-03-31", "P6W", "2027-02-17"],
    ["2027-01-01", "P1W", "2026-12-25"],
    ["2027-01-31", "P3M", "2026-10-31"],
  ])("Vertragsende %s, Frist %s: %s", (ende, frist, kuendigenBis) => {
    expect(letzterKuendigungstag(ende, frist)).toBe(kuendigenBis);
  });

  it("ist für jedes Ende in vier Jahren der späteste Tag, dessen Frist rechtzeitig endet", () => {
    for (let ende = "2026-01-01"; ende < "2030-01-01"; ende = addDays(ende, 1)) {
      for (const frist of ["P1W", "P6W", "P1M", "P2M", "P3M", "P6M", "P12M", "P13M"]) {
        const tag = letzterKuendigungstag(ende, frist);
        expect(fristende(tag, frist) <= ende, `${ende} ${frist}: ${tag} zu spät`).toBe(true);
        expect(fristende(addDays(tag, 1), frist) > ende, `${ende} ${frist}: ${tag} zu früh`).toBe(true);
      }
    }
  });
});

describe("Nächster Kündigungstermin (#4050)", () => {
  const software = vertrag("2027-04-30", 12, "P3M");

  it("bleibt am letzten Kündigungstag stehen und springt am Tag danach zur nächsten Laufzeit", () => {
    expect(naechsterKuendigungstermin(software, "2026-12-26")).toEqual({ kuendigenBis: "2027-01-31", vertragsende: "2027-04-30" });
    expect(naechsterKuendigungstermin(software, "2027-01-31")).toEqual({ kuendigenBis: "2027-01-31", vertragsende: "2027-04-30" });
    expect(naechsterKuendigungstermin(software, "2027-02-01")).toEqual({ kuendigenBis: "2028-01-31", vertragsende: "2028-04-30" });
    expect(naechsterKuendigungstermin(software, "2040-02-01")).toEqual({ kuendigenBis: "2041-01-31", vertragsende: "2041-04-30" });
  });

  it("bleibt am Monatsletzten, auch über den Februar und das Schaltjahr", () => {
    const monatlich = vertrag("2027-01-31", 1, "P1M");
    expect(naechsterKuendigungstermin(monatlich, "2027-01-15")?.vertragsende).toBe("2027-02-28");
    expect(naechsterKuendigungstermin(monatlich, "2027-02-10")?.vertragsende).toBe("2027-03-31");
    expect(naechsterKuendigungstermin(vertrag("2027-02-28", 12, "P1M"), "2027-06-01")).toEqual({ kuendigenBis: "2028-01-31", vertragsende: "2028-02-29" });
    // Der 30. ist kein Monatsletzter: Er kommt nach dem Februar wieder
    expect(naechsterKuendigungstermin(vertrag("2027-01-30", 1, "P1W"), "2027-02-25")).toEqual({ kuendigenBis: "2027-03-23", vertragsende: "2027-03-30" });
  });

  it("überspringt Laufzeiten, wenn die Kündigungsfrist länger ist als die Verlängerung", () => {
    expect(naechsterKuendigungstermin(vertrag("2026-06-30", 1, "P3M"), "2026-12-26")).toEqual({ kuendigenBis: "2026-12-31", vertragsende: "2027-03-31" });
  });

  it("kennt ohne Verlängerung nur das Ende der Mindestlaufzeit", () => {
    expect(naechsterKuendigungstermin(vertrag("2027-04-30", null, "P3M"), "2027-01-31")?.vertragsende).toBe("2027-04-30");
    expect(naechsterKuendigungstermin(vertrag("2027-04-30", null, "P3M"), "2027-02-01")).toBeNull();
  });

  it("ohne Angaben gibt es keinen Termin", () => {
    expect(naechsterKuendigungstermin({ minTermEnd: null, renewalMonths: null, noticePeriod: null }, "2026-12-26")).toBeNull();
  });

  it("überspringt an keinem Tag einen Termin, der noch zu schaffen wäre", () => {
    for (const laufzeit of [
      software,
      vertrag("2026-01-31", 1, "P3M"),
      vertrag("2025-08-30", 5, "P6W"),
      vertrag("2026-02-28", 24, "P1M"),
      vertrag("2026-01-31", 1, "P1W"),
    ]) {
      const alle = Array.from(
        { length: 80 },
        (_, i) => naechsterKuendigungstermin({ ...laufzeit, renewalMonths: null, minTermEnd: ende(laufzeit, i) }, "0001-01-01")!,
      );
      for (let heute = "2025-06-01"; heute < "2029-01-01"; heute = addDays(heute, 9)) {
        expect(naechsterKuendigungstermin(laufzeit, heute), heute).toEqual(alle.find((t) => t.kuendigenBis >= heute));
      }
    }
  });
});

/** Ende der Laufzeit `nummer`, vorwärts gerechnet: Beginn am Tag nach der Mindestlaufzeit, Ende am Tag vor dem Jahrestag des Beginns */
function ende({ minTermEnd, renewalMonths }: Vertragslaufzeit, nummer: number): string {
  const beginn = addDays(minTermEnd!, 1);
  const tag = Number(beginn.slice(8, 10));
  if (tag === 1) return addDays(addMonthsAnchored(beginn, nummer * renewalMonths!, 1), -1);
  return addMonthsAnchored(beginn, nummer * renewalMonths!, tag - 1);
}

describe("Termin einer Vorlage (#4050)", () => {
  const vorlage = { ...vertrag("2027-04-30", 12, "P3M"), endDate: null, noticeDoneFor: null };

  it("fällt weg, wenn die Vorlage bis zum Vertragsende ohnehin endet", () => {
    expect(kuendigungstermin({ ...vorlage, endDate: "2027-04-30" }, "2026-12-26")).toBeNull();
    expect(kuendigungstermin({ ...vorlage, endDate: "2027-03-31" }, "2026-12-26")).toBeNull();
    expect(kuendigungstermin({ ...vorlage, endDate: "2027-05-01" }, "2026-12-26")).toMatchObject({ erledigt: false });
  });

  it("ist abgehakt nur für diese Laufzeit, die nächste ist wieder offen", () => {
    const abgehakt = { ...vorlage, noticeDoneFor: "2027-04-30" };
    expect(kuendigungstermin(abgehakt, "2027-01-31")).toEqual({ kuendigenBis: "2027-01-31", vertragsende: "2027-04-30", erledigt: true });
    expect(kuendigungstermin(abgehakt, "2027-02-01")).toEqual({ kuendigenBis: "2028-01-31", vertragsende: "2028-04-30", erledigt: false });
  });
});

describe("letzte Rechnung nach der Kündigung (#4643)", () => {
  const takt = { nextDate: "2027-01-01", recurrence: "P1M", anchorDay: 1, servicePeriod: "vorher" as const, endDate: null };
  const letzte = (felder: Partial<Parameters<typeof letzteRechnungNachKuendigung>[0]> = {}, ende = "2027-06-30") =>
    letzteRechnungNachKuendigung({ ...takt, ...felder }, ende);

  it("im Nachhinein abgerechnet kommt die Rechnung nach dem Vertragsende noch dazu", () => {
    expect(letzte()).toEqual({ bis: "2027-07-01", zeitraum: { from: "2027-06-01", to: "2027-06-30" } });
    expect(letzte({ recurrence: "P1Y", nextDate: "2027-07-01" })).toEqual({ bis: "2027-07-01", zeitraum: { from: "2026-07-01", to: "2027-06-30" } });
  });

  it("endet der Vertrag mitten im Zeitraum, zählt die Rechnung darüber mit", () => {
    expect(letzte({}, "2027-06-15")).toEqual({ bis: "2027-07-01", zeitraum: { from: "2027-06-01", to: "2027-06-30" } });
  });

  it.each([
    ["monatlich am 15.", { nextDate: "2027-01-15", anchorDay: 15 }, "2027-07-10", "2027-08-15", "2027-07-01", "2027-07-31"],
    ["monatlich am 31.", { nextDate: "2027-01-31", anchorDay: 31 }, "2027-06-15", "2027-07-31", "2027-06-01", "2027-06-30"],
    ["vierteljährlich am 15.", { nextDate: "2027-01-15", anchorDay: 15, recurrence: "P3M" }, "2027-07-10", "2027-10-15", "2027-07-01", "2027-09-30"],
    ["wöchentlich", { nextDate: "2027-01-01", recurrence: "P1W" }, "2027-06-30", "2027-07-02", "2027-06-25", "2027-07-01"],
  ])("liegt das Vertragsende erst im Zeitraum eines späteren Termins, zählt dieser: %s", (_fall, felder, ende, bis, from, to) => {
    expect(letzte(felder, ende)).toEqual({ bis, zeitraum: { from, to } });
  });

  it.each([
    ["jährlich bis zum Vertragsende", { nextDate: "2026-11-15", recurrence: "P1Y" }, "2027-11-14", "2027-11-15", "2026-11-15", "2027-11-14"],
    ["monatlich, Vertragsende mitten im Zeitraum", { nextDate: "2027-01-15" }, "2027-06-30", "2027-07-15", "2027-06-15", "2027-07-14"],
    ["monatlich, Vertragsende am Tag der Rechnung", { nextDate: "2027-01-15" }, "2027-06-15", "2027-07-15", "2027-06-15", "2027-07-14"],
  ])("bis zum Vortag abgerechnet, kommt die letzte Rechnung ebenso dazu (#4633): %s", (_fall, felder, ende, bis, from, to) => {
    expect(letzte({ ...felder, anchorDay: 15, servicePeriod: "vortag" }, ende)).toEqual({ bis, zeitraum: { from, to } });
  });

  it("die Zeiträume „laufend“, „ab“, „folgend“, „bis“ und „keiner“ enden mit dem Vertragsende", () => {
    for (const servicePeriod of ["laufend", "ab", "folgend", "bis", "keiner"] as const) {
      expect(letzte({ servicePeriod })).toEqual({ bis: "2027-06-30", zeitraum: null });
    }
  });

  it("ist der letzte Zeitraum schon abgerechnet, kommt nichts mehr dazu", () => {
    expect(letzte({ nextDate: "2027-08-01" })).toEqual({ bis: "2027-06-30", zeitraum: null });
  });

  it("verlängert ein früheres Ende der Vorlage nicht", () => {
    expect(letzte({ nextDate: "2027-01-15", anchorDay: 15, endDate: "2027-07-10" })).toEqual({ bis: "2027-06-30", zeitraum: null });
    expect(letzte({ nextDate: "2027-01-15", anchorDay: 15, endDate: "2027-07-20" }, "2027-07-10").bis).toBe("2027-07-15");
  });

  it("endet auch am Rand des Kalenders", () => {
    expect(letzte({ recurrence: "P1Y" }, "9999-12-31")).toEqual({ bis: "9999-12-31", zeitraum: null });
  });

  it("eine gekündigte Vorlage erinnert nicht wieder, auch wenn ihre letzte Rechnung erst nach der nächsten Laufzeit kommt", () => {
    const jaehrlich = { ...takt, recurrence: "P1Y", nextDate: "2028-01-01" };
    const { bis } = letzteRechnungNachKuendigung(jaehrlich, "2027-06-30");
    expect(bis).toBe("2028-01-01");
    const monatsweise = { ...vertrag("2027-06-30", 1, "P1M"), ...jaehrlich, endDate: bis, noticeDoneFor: "2027-06-30" };
    expect(kuendigungstermin(monatsweise, "2027-02-01")).toBeNull();
    expect(kuendigungstermin(monatsweise, "2027-06-15")).toBeNull();
    // Nur abgehakt, ohne dieses Ende: Der Vertrag läuft weiter, die nächste Laufzeit ist offen
    expect(kuendigungstermin({ ...monatsweise, endDate: null }, "2027-06-15")).toMatchObject({ vertragsende: "2027-07-31", erledigt: false });
  });
});

describe("Prüfung der Angaben (#4050)", () => {
  const leer = { minTermEnd: null, renewalMonths: null, noticePeriod: null };

  it("alles leer, ohne Verlängerung und vollständig sind in Ordnung", () => {
    for (const angaben of [leer, vertrag("2027-04-30", null, "P3M"), vertrag("2027-04-30", 120, "P99W")]) {
      expect(Object.values(laufzeitFehler(angaben))).toEqual([null, null, null]);
    }
  });

  it("nennt je Feld, was fehlt", () => {
    expect(laufzeitFehler({ ...leer, minTermEnd: "2027-04-30" })).toMatchObject({ minTermEnd: null, noticePeriod: "Kündigungsfrist fehlt." });
    expect(laufzeitFehler({ ...leer, noticePeriod: "P3M" }).minTermEnd).toMatch(/Mindestlaufzeit fehlt/);
    expect(laufzeitFehler({ ...leer, renewalMonths: 12 })).toMatchObject({ minTermEnd: expect.any(String), noticePeriod: expect.any(String) });
  });

  it.each([0, 121, 1.5, -1])("lehnt eine Verlängerung um %s Monate ab", (monate) => {
    expect(laufzeitFehler(vertrag("2027-04-30", monate, "P3M")).renewalMonths).toMatch(/zwischen 1 und 120/);
  });

  it.each(["P0M", "P100W", "P1Y", "P14D", "3M", ""])("lehnt die Kündigungsfrist „%s“ ab", (frist) => {
    expect(laufzeitFehler(vertrag("2027-04-30", 12, frist)).noticePeriod).toMatch(/zwischen 1 und 99/);
  });

  it("schreibt die Frist in Einzahl und Mehrzahl", () => {
    expect(["P1W", "P6W", "P1M", "P3M"].map(kuendigungsfristText)).toEqual(["1 Woche", "6 Wochen", "1 Monat", "3 Monate"]);
  });
});
