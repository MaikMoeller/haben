import { formatEuro } from "@haben/core";
import { describe, expect, it } from "vitest";
import { gruendungAus, gruendungBuchung } from "./gruendung.ts";

const HEUTE = "2026-10-04";
const KEIN_FEHLER = { stammkapital: null, eingefordert: null, tag: null };
const eingabe = { stammkapital: "25.000", eingefordert: "", tag: "2026-09-15" };

describe("Stammkapital beim Einrichten (#4172)", () => {
  it("ohne Stammkapital ist die Frage übersprungen, auch mit vorbelegtem Tag", () => {
    expect(gruendungAus({ ...eingabe, stammkapital: " " }, "gmbh", HEUTE)).toEqual({ fehler: KEIN_FEHLER });
  });

  it("nimmt ohne Angabe das ganze Stammkapital als eingefordert, bei der UG immer", () => {
    const voll = { stammkapital: 2_500_000, eingefordert: 2_500_000, tag: eingabe.tag };
    expect(gruendungAus(eingabe, "gmbh", HEUTE)).toEqual({ gruendung: voll, fehler: KEIN_FEHLER });
    expect(gruendungAus({ ...eingabe, eingefordert: "12.500" }, "gmbh", HEUTE).gruendung).toEqual({ ...voll, eingefordert: 1_250_000 });
    expect(gruendungAus({ ...eingabe, stammkapital: "1000", eingefordert: "500" }, "ug", HEUTE).gruendung).toMatchObject({ eingefordert: 100_000 });
  });

  it.each([
    [{ stammkapital: "viel" }, "stammkapital"],
    [{ stammkapital: "10.000" }, "stammkapital"],
    [{ eingefordert: "halb" }, "eingefordert"],
    [{ eingefordert: "5.000" }, "eingefordert"],
    [{ tag: "" }, "tag"],
    [{ tag: "2026-10-05" }, "tag"],
  ] as const)("%o meldet den Fehler am Feld %s", (anders, feld) => {
    const { gruendung, fehler } = gruendungAus({ ...eingabe, ...anders }, "gmbh", HEUTE);
    expect(gruendung).toBeUndefined();
    expect(Object.entries(fehler).flatMap(([key, text]) => (text ? [key] : []))).toEqual([feld]);
  });

  it("zeigt in der Rückfrage Tag und jede Zeile der Buchung", () => {
    expect(gruendungBuchung("SKR04", { stammkapital: 2_500_000, eingefordert: 1_250_000, tag: "2026-09-15" })).toEqual([
      { label: "Buchungstag", value: "15.09.2026" },
      { label: "Soll 3510 Gesellschafter", value: formatEuro(1_250_000) },
      { label: "Soll 2910 Später einzuzahlen", value: formatEuro(1_250_000) },
      { label: "Haben 2900 Gezeichnetes Kapital", value: formatEuro(2_500_000) },
    ]);
  });
});
