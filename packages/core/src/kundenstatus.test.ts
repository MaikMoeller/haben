import { describe, expect, it } from "vitest";
import { kundenStatus, kundenStichtag } from "./kundenstatus.ts";

/* Status je Kunde (#3181), von Hand gerechnet; Schwelle 3 Monate, wo nichts anderes steht */

const jahr2026 = { von: "2026-01-01", bis: "2026-12-31" };
const q1 = { von: "2026-01-01", bis: "2026-03-31" };
const q3 = { von: "2026-07-01", bis: "2026-09-30" };
const juni = { von: "2026-06-01", bis: "2026-06-30" };
const bisMaerz = ["2026-01-15", "2026-02-15", "2026-03-15"];
const status = (tage: string[], zeitraum = jahr2026, heute = "2026-12-31", schwelle = 3) => kundenStatus(tage, zeitraum, heute, schwelle).status;

describe("Status eines Kunden", () => {
  it("monatlich bis März, keine seit Juni: im Juli eingeschlafen, im Jahr wie im 3. Quartal", () => {
    expect(kundenStatus(bisMaerz, jahr2026, "2026-07-10", 3)).toEqual({ status: "eingeschlafen", letzteRechnung: "2026-03-15" });
    expect(status(bisMaerz, q3, "2026-07-10")).toBe("eingeschlafen");
  });

  it("erst nach der Schwelle: 15.03. plus 3 Monate ist der 15.06., eingeschlafen ab dem 16.06.", () => {
    expect(status(bisMaerz, jahr2026, "2026-06-15")).toBe("neu");
    expect(status(bisMaerz, jahr2026, "2026-06-16")).toBe("eingeschlafen");
  });

  it("die Schwelle ist einstellbar", () => {
    expect(status(bisMaerz, jahr2026, "2026-07-10", 4)).toBe("neu");
    expect(status(bisMaerz, jahr2026, "2026-04-16", 1)).toBe("eingeschlafen");
  });

  it("Monatsende und Schalttag: 30.11. plus 3 und 29.02. plus 12 Monate sind der 28.02.", () => {
    const november = ["2025-09-30", "2025-10-31", "2025-11-30"];
    expect(status(november, jahr2026, "2026-02-28")).toBe("wiederkehrend");
    expect(status(november, jahr2026, "2026-03-01")).toBe("eingeschlafen");
    const schalttag = ["2023-12-29", "2024-01-29", "2024-02-29"];
    const jahr2025 = { von: "2025-01-01", bis: "2025-12-31" };
    expect(status(schalttag, jahr2025, "2025-02-28", 12)).toBe("wiederkehrend");
    expect(status(schalttag, jahr2025, "2025-03-01", 12)).toBe("eingeschlafen");
  });

  it("ein vergangener Zeitraum zählt bis zu seinem Ende; spätere Rechnungen ändern ihn nicht", () => {
    expect(kundenStatus([...bisMaerz, "2026-08-01"], q1, "2026-12-31", 3)).toEqual({ status: "neu", letzteRechnung: "2026-03-15" });
    expect(status([...bisMaerz, "2026-08-01"], juni)).toBe("eingeschlafen");
    expect(kundenStichtag(q1, "2026-12-31")).toBe("2026-03-31");
    expect(kundenStichtag(jahr2026, "2026-07-10")).toBe("2026-07-10");
  });

  it("eine Rechnung am Stichtag zählt: heute und am letzten Tag eines vergangenen Zeitraums", () => {
    expect(kundenStatus(["2026-07-10"], jahr2026, "2026-07-10", 3)).toEqual({ status: "neu", letzteRechnung: "2026-07-10" });
    expect(kundenStatus(["2026-03-31"], q1, "2026-12-31", 3)).toEqual({ status: "neu", letzteRechnung: "2026-03-31" });
  });

  it("neu nur, wenn die erste Rechnung im Zeitraum liegt, auch am ersten Tag", () => {
    expect(status(["2026-07-01"], q3)).toBe("neu");
    expect(status(["2026-06-30", "2026-08-10"], q3)).toBe("aktiv");
  });

  it("wiederkehrend ab drei Kalendermonaten in zwölf Monaten; mehrere Rechnungen im Monat zählen einmal", () => {
    expect(status(["2025-11-30", "2026-02-28", "2026-05-31"], juni)).toBe("wiederkehrend");
    expect(status(["2026-05-01", "2026-05-15", "2026-05-31", "2026-06-10"], juni)).toBe("aktiv");
    // 10.06.2025 liegt genau zwölf Monate zurück und damit nicht mehr im Fenster
    expect(status(["2025-06-10", "2026-05-10", "2026-06-10"], juni)).toBe("aktiv");
    expect(status(["2025-06-11", "2026-05-10", "2026-06-10"], juni)).toBe("wiederkehrend");
  });

  it("wer nie regelmäßig Rechnungen bekam, schläft nicht ein", () => {
    expect(status(["2024-03-01", "2025-03-01"])).toBe("aktiv");
  });

  it("Grenzfälle aus der Doku: zwei Rechnungen im Jahr je nach Tag, früher monatlich und dann nur noch eine", () => {
    expect(status(["2025-07-20", "2026-01-15", "2026-07-10"], jahr2026, "2026-07-10")).toBe("wiederkehrend");
    expect(status(["2025-07-05", "2026-01-15", "2026-07-10"], jahr2026, "2026-07-10")).toBe("aktiv");
    const monatlich2024 = Array.from({ length: 12 }, (_, i) => `2024-${String(i + 1).padStart(2, "0")}-20`);
    expect(status([...monatlich2024, "2025-11-20"])).toBe("aktiv");
  });

  it("ohne Rechnung, etwa nur mit einem Storno: aktiv ohne Datum", () => {
    expect(kundenStatus([], jahr2026, "2026-12-31", 3)).toEqual({ status: "aktiv", letzteRechnung: null });
  });

  describe("Rechnungen mit künftigem Datum, angesehen am 10.07.2026", () => {
    const heute = "2026-07-10";
    const q4 = { von: "2026-10-01", bis: "2026-12-31" };
    const stand = (tage: string[], zeitraum = jahr2026) => {
      const { status: s, letzteRechnung } = kundenStatus(tage, zeitraum, heute, 3);
      return [s, letzteRechnung];
    };

    it("nur künftige: neu mit ihrem Datum, im laufenden wie im künftigen Zeitraum, schon ab morgen", () => {
      expect(stand(["2026-12-20"])).toEqual(["neu", "2026-12-20"]);
      expect(stand(["2026-12-20"], q4)).toEqual(["neu", "2026-12-20"]);
      expect(stand(["2026-07-11"])).toEqual(["neu", "2026-07-11"]);
      expect(stand(["2026-12-31"])).toEqual(["neu", "2026-12-31"]);
      expect(stand(["2026-09-30", "2026-12-20"], q3)).toEqual(["neu", "2026-09-30"]);
    });

    it("nur künftige, die erste vor dem Zeitraum: nicht neu", () => {
      expect(stand(["2026-08-20", "2026-11-10"], q4)).toEqual(["aktiv", "2026-11-10"]);
      expect(stand(["2026-08-15", "2026-09-15", "2026-10-15"], q4)).toEqual(["wiederkehrend", "2026-10-15"]);
    });

    it("mehrere künftige, die neueste zuerst wie aus der Datenbank: dasselbe Ergebnis", () => {
      expect(stand(["2026-12-20", "2026-09-30"])).toEqual(["neu", "2026-12-20"]);
      expect(stand(["2026-11-10", "2026-08-20"], q4)).toEqual(["aktiv", "2026-11-10"]);
    });

    it("nach dem Ende des Zeitraums zählt keine, auch nicht in einem vergangenen", () => {
      expect(stand(["2027-01-01"])).toEqual(["aktiv", null]);
      expect(stand(["2026-04-01"], q1)).toEqual(["aktiv", null]);
    });

    it("neben einer Rechnung bis heute zählt eine künftige noch nicht: ein, zwei und regelmäßige", () => {
      expect(stand(["2026-02-10", "2026-12-20"])).toEqual(["neu", "2026-02-10"]);
      expect(stand(["2026-02-10", "2026-12-20"], q4)).toEqual(["aktiv", "2026-02-10"]);
      expect(stand(["2026-02-10", "2026-05-10", "2026-12-20"])).toEqual(["neu", "2026-05-10"]);
      expect(stand(["2026-07-10", "2026-07-11"])).toEqual(["neu", "2026-07-10"]);
      expect(stand(["2026-04-15", "2026-05-15", "2026-06-15", "2026-12-20"], q4)).toEqual(["wiederkehrend", "2026-06-15"]);
    });

    it("eine künftige weckt einen eingeschlafenen Kunden erst an ihrem Tag", () => {
      expect(stand([...bisMaerz, "2026-12-20"])).toEqual(["eingeschlafen", "2026-03-15"]);
      expect(stand(["2025-08-15", "2025-09-15", "2025-10-15", "2026-12-01"])).toEqual(["eingeschlafen", "2025-10-15"]);
      expect(kundenStatus([...bisMaerz, "2026-12-20"], jahr2026, "2026-12-20", 3)).toEqual({ status: "neu", letzteRechnung: "2026-12-20" });
    });
  });
});
