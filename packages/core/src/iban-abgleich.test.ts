import { describe, expect, it } from "vitest";
import { geltendeIban, gruppierteIban, ibanAbgleich } from "./iban-abgleich.ts";

const KONTAKT = "DE89370400440532013000";
const RECHNUNG = "DE02120300000000202051";

describe("IBAN-Abgleich am Beleg (#410)", () => {
  it("ohne IBAN in der E-Rechnung gibt es nichts abzugleichen", () => {
    expect(ibanAbgleich({ kontaktIban: KONTAKT, rechnungsIban: null }, [])).toEqual({ art: "keine" });
    expect(ibanAbgleich({ kontaktIban: null, rechnungsIban: null }, [])).toEqual({ art: "keine" });
  });

  it("ohne IBAN am Kontakt ist die IBAN der E-Rechnung ungeprüft, bis sie für genau diese IBAN bestätigt ist", () => {
    expect(ibanAbgleich({ kontaktIban: null, rechnungsIban: RECHNUNG }, [])).toEqual({ art: "ungeprueft", rechnungsIban: RECHNUNG, entscheidung: null });
    const bestaetigt = { kontaktIban: null, rechnungsIban: RECHNUNG, wahl: "e-rechnung" as const, am: new Date("2026-09-02"), von: "max" };
    expect(ibanAbgleich({ kontaktIban: null, rechnungsIban: RECHNUNG }, [bestaetigt])).toEqual({
      art: "ungeprueft",
      rechnungsIban: RECHNUNG,
      entscheidung: bestaetigt,
    });
    // Eine Bestätigung für eine andere IBAN oder eine Entscheidung bei Abweichung gilt nicht
    const andere = { ...bestaetigt, rechnungsIban: "DE75512108001245126199" };
    const abweichend = { ...bestaetigt, kontaktIban: KONTAKT };
    expect(ibanAbgleich({ kontaktIban: null, rechnungsIban: RECHNUNG }, [andere, abweichend])).toMatchObject({ entscheidung: null });
  });

  it("gleiche IBAN, auch anders geschrieben, ist kein Hinweis", () => {
    expect(ibanAbgleich({ kontaktIban: "de89 3704 0044 0532 0130 00", rechnungsIban: KONTAKT }, [])).toEqual({ art: "gleich", rechnungsIban: KONTAKT });
  });

  it("abweichende IBAN ohne Entscheidung ist offen", () => {
    expect(ibanAbgleich({ kontaktIban: KONTAKT, rechnungsIban: "DE02 1203 0000 0000 2020 51" }, [])).toEqual({
      art: "abweichend",
      kontaktIban: KONTAKT,
      rechnungsIban: RECHNUNG,
      entscheidung: null,
    });
  });

  it("die jüngste Entscheidung für genau dieses Paar gilt; eine für ein anderes Paar nicht", () => {
    const alt = { kontaktIban: "DE75512108001245126199", rechnungsIban: RECHNUNG, wahl: "e-rechnung" as const, am: new Date("2026-09-01"), von: "max" };
    const erst = { kontaktIban: KONTAKT, rechnungsIban: RECHNUNG, wahl: "e-rechnung" as const, am: new Date("2026-09-02"), von: "max" };
    const dann = { kontaktIban: KONTAKT, rechnungsIban: RECHNUNG, wahl: "kontakt" as const, am: new Date("2026-09-03"), von: "erika" };
    expect(ibanAbgleich({ kontaktIban: KONTAKT, rechnungsIban: RECHNUNG }, [alt])).toMatchObject({ art: "abweichend", entscheidung: null });
    expect(ibanAbgleich({ kontaktIban: KONTAKT, rechnungsIban: RECHNUNG }, [dann, erst, alt])).toMatchObject({ art: "abweichend", entscheidung: dann });
    // Ändert sich die IBAN des Kontakts, ist neu zu entscheiden
    expect(ibanAbgleich({ kontaktIban: "DE44500105175407324931", rechnungsIban: RECHNUNG }, [dann, erst])).toMatchObject({ entscheidung: null });
  });

  it("geltende IBAN: Kontakt, bei Gleichheit der Kontakt, ungeprüft die E-Rechnung, abweichend nur mit Entscheidung", () => {
    expect(geltendeIban({ kontaktIban: KONTAKT, rechnungsIban: null }, [])).toEqual({ iban: KONTAKT, herkunft: "kontakt" });
    // Ungeprüft gilt die IBAN der E-Rechnung erst nach Bestätigung (#410, Folge)
    expect(geltendeIban({ kontaktIban: null, rechnungsIban: RECHNUNG }, [])).toEqual({ iban: null, herkunft: null, offen: true });
    expect(
      geltendeIban({ kontaktIban: null, rechnungsIban: RECHNUNG }, [
        { kontaktIban: null, rechnungsIban: RECHNUNG, wahl: "e-rechnung", am: new Date(), von: "max" },
      ]),
    ).toEqual({ iban: RECHNUNG, herkunft: "e-rechnung", entschieden: true });
    expect(geltendeIban({ kontaktIban: null, rechnungsIban: null }, [])).toEqual({ iban: null, herkunft: null });
    expect(geltendeIban({ kontaktIban: KONTAKT, rechnungsIban: KONTAKT }, [])).toEqual({ iban: KONTAKT, herkunft: "kontakt" });
    expect(geltendeIban({ kontaktIban: KONTAKT, rechnungsIban: RECHNUNG }, [])).toEqual({ iban: null, herkunft: null, offen: true });
    const wahl = (w: "kontakt" | "e-rechnung") => [{ kontaktIban: KONTAKT, rechnungsIban: RECHNUNG, wahl: w, am: new Date(), von: "max" }];
    expect(geltendeIban({ kontaktIban: KONTAKT, rechnungsIban: RECHNUNG }, wahl("kontakt"))).toEqual({ iban: KONTAKT, herkunft: "kontakt", entschieden: true });
    expect(geltendeIban({ kontaktIban: KONTAKT, rechnungsIban: RECHNUNG }, wahl("e-rechnung"))).toEqual({
      iban: RECHNUNG,
      herkunft: "e-rechnung",
      entschieden: true,
    });
  });

  it("gruppiert in Vierergruppen", () => {
    expect(gruppierteIban("de02120300000000202051")).toBe("DE02 1203 0000 0000 2020 51");
  });
});

describe("mehrere Bankverbindungen am Kontakt (#915)", () => {
  const ZWEITE = "DE02100100100006820101";
  const FREMD = "DE75512108001245126199";
  const quellen = (rechnungsIban: string | null) => ({ kontaktIban: KONTAKT, weitereIbans: [ZWEITE], rechnungsIban });
  const wahl = (kontaktIban: string, rechnungsIban: string | null, am = "2026-09-02") => ({
    kontaktIban,
    rechnungsIban,
    wahl: "bankverbindung" as const,
    am: new Date(am),
    von: "max",
  });

  it("nennt die E-Rechnung eine weitere des Kontakts, ist sie bekannt und gilt für diesen Beleg", () => {
    expect(ibanAbgleich(quellen(ZWEITE), [])).toMatchObject({ art: "gleich" });
    expect(geltendeIban(quellen(ZWEITE), [])).toEqual({ iban: ZWEITE, herkunft: "kontakt" });
    expect(geltendeIban(quellen(null), [])).toEqual({ iban: KONTAKT, herkunft: "kontakt" });
  });

  it("eine fremde sperrt wie bei einer einzigen", () => {
    expect(ibanAbgleich(quellen(FREMD), [])).toMatchObject({ art: "abweichend", kontaktIban: KONTAKT });
    expect(geltendeIban(quellen(FREMD), [])).toEqual({ iban: null, herkunft: null, offen: true });
  });

  it("am Beleg gewählt gilt eine andere des Kontakts, mit und ohne IBAN in der E-Rechnung", () => {
    for (const rechnungsIban of [null, ZWEITE, FREMD]) {
      expect(geltendeIban(quellen(rechnungsIban), [wahl(ZWEITE, rechnungsIban)])).toEqual({ iban: ZWEITE, herkunft: "kontakt", entschieden: true });
    }
    // Zurück auf die bevorzugte: die jüngste Wahl gilt
    expect(geltendeIban(quellen(ZWEITE), [wahl(KONTAKT, ZWEITE, "2026-09-03"), wahl(ZWEITE, ZWEITE)])).toMatchObject({ iban: KONTAKT });
  });

  it("die Wahl fällt weg, sobald der Kontakt die Bankverbindung nicht mehr führt oder die E-Rechnung eine andere IBAN nennt", () => {
    const entfallen = { iban: KONTAKT, herkunft: "kontakt", entschieden: true, entfallen: true };
    expect(geltendeIban({ kontaktIban: KONTAKT, rechnungsIban: null }, [wahl(ZWEITE, null)])).toEqual(entfallen);
    // Auch wenn die E-Rechnung gerade die bevorzugte nennt: Gewählt war eine andere
    expect(geltendeIban({ kontaktIban: KONTAKT, rechnungsIban: KONTAKT }, [wahl(ZWEITE, KONTAKT)])).toEqual(entfallen);
    expect(geltendeIban(quellen(FREMD), [wahl(ZWEITE, null)])).toEqual({ iban: null, herkunft: null, offen: true });
  });

  it("nur die jüngste Entscheidung zählt: Passt sie nicht mehr, lebt keine ältere wieder auf", () => {
    const erst = { ...wahl(KONTAKT, FREMD, "2026-09-01"), wahl: "e-rechnung" as const };
    // Danach ausdrücklich die weitere gewählt, die der Kontakt inzwischen nicht mehr führt
    expect(geltendeIban({ kontaktIban: KONTAKT, rechnungsIban: FREMD }, [erst, wahl(ZWEITE, FREMD)])).toEqual({ iban: null, herkunft: null, offen: true });
    // Danach bei einer anderen bevorzugten entschieden, dann die alte wieder bevorzugt
    const dann = { ...wahl(ZWEITE, FREMD), wahl: "kontakt" as const };
    expect(ibanAbgleich({ kontaktIban: KONTAKT, rechnungsIban: FREMD }, [dann, erst])).toMatchObject({ art: "abweichend", entscheidung: null });
  });

  it("an eine im Kontakt deaktivierte IBAN geht nichts, auch nicht mit einer Bestätigung nur für den Beleg", () => {
    const deaktiviert = { rechnungsIban: FREMD, deaktivierteIbans: ["DE75 5121 0800 1245 1261 99"] };
    for (const kontaktIban of [null, KONTAKT]) {
      const bestaetigt = [{ kontaktIban, rechnungsIban: FREMD, wahl: "e-rechnung" as const, am: new Date("2026-09-02"), von: "max" }];
      expect(geltendeIban({ kontaktIban, ...deaktiviert }, bestaetigt)).toEqual({ iban: null, herkunft: null, offen: true });
      expect(ibanAbgleich({ kontaktIban, ...deaktiviert }, bestaetigt)).toMatchObject({ entscheidung: null });
    }
    // Die des Kontakts zu behalten, bleibt eine gültige Entscheidung
    expect(geltendeIban({ kontaktIban: KONTAKT, ...deaktiviert }, [{ ...wahl(KONTAKT, FREMD), wahl: "kontakt" as const }])).toMatchObject({ iban: KONTAKT });
  });

  it("gegen die IBAN der E-Rechnung entschieden: Das gilt weiter, wenn sie später doch in den Kontakt kommt", () => {
    const behalten = { ...wahl(KONTAKT, FREMD), wahl: "kontakt" as const };
    const bekannt = { kontaktIban: KONTAKT, weitereIbans: [FREMD], rechnungsIban: FREMD };
    expect(ibanAbgleich(bekannt, [])).toEqual({ art: "gleich", rechnungsIban: FREMD });
    expect(ibanAbgleich(bekannt, [behalten])).toEqual({
      art: "gleich",
      rechnungsIban: FREMD,
      dagegen: { iban: KONTAKT, entscheidung: behalten, entfallen: false },
    });
    expect(geltendeIban(bekannt, [behalten])).toEqual({ iban: KONTAKT, herkunft: "kontakt", entschieden: true });
    // Erst wer sie zur bevorzugten macht oder am Beleg wählt, überweist dorthin
    expect(geltendeIban({ kontaktIban: FREMD, weitereIbans: [KONTAKT], rechnungsIban: FREMD }, [behalten])).toEqual({ iban: FREMD, herkunft: "kontakt" });
    expect(geltendeIban(bekannt, [behalten, wahl(FREMD, FREMD, "2026-09-03")])).toMatchObject({ iban: FREMD });
    expect(ibanAbgleich(bekannt, [behalten, wahl(FREMD, FREMD, "2026-09-03")])).toEqual({ art: "gleich", rechnungsIban: FREMD });
  });

  it("gilt die gewählte statt der IBAN der E-Rechnung nicht mehr, geht der Beleg an die bevorzugte, nicht still an die abgelehnte", () => {
    const danach = { kontaktIban: KONTAKT, weitereIbans: [FREMD], deaktivierteIbans: [ZWEITE], rechnungsIban: FREMD };
    for (const abgelehnt of [wahl(ZWEITE, FREMD), { ...wahl(ZWEITE, FREMD), wahl: "kontakt" as const }]) {
      expect(geltendeIban(danach, [abgelehnt])).toEqual({ iban: KONTAKT, herkunft: "kontakt", entschieden: true, entfallen: true });
    }
  });

  it("wechselt nur die bevorzugte, bleibt eine ausdrücklich gewählte; eine Entscheidung zur Abweichung ist neu zu treffen", () => {
    const danach = { kontaktIban: ZWEITE, weitereIbans: [KONTAKT], rechnungsIban: FREMD };
    expect(geltendeIban(danach, [wahl(KONTAKT, FREMD)])).toMatchObject({ iban: KONTAKT, entschieden: true });
    expect(geltendeIban(danach, [{ ...wahl(KONTAKT, FREMD), wahl: "kontakt" as const }])).toEqual({ iban: null, herkunft: null, offen: true });
  });
});
