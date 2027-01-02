import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { betragszeileAus } from "../lib/betragszeile.ts";
import { dauerbelegErrors, mitSatzWahl, formularWerte, SichtcheckRueckfrage } from "./DauerbelegForm.tsx";
import type { DauerbelegValues } from "../lib/dauerbeleg.ts";
import { sichtcheckVorSpeichern } from "./use-sichtcheck-speichern.ts";
import { DauerbelegTermine, type DauerbelegState } from "./DauerbelegTeile.tsx";

// Die Kontaktauswahl des Formulars zieht die Server Functions und damit die Umgebungsprüfung nach; hier wird nichts davon
// gebraucht, geprüft werden nur die Fehler je Feld
vi.mock("../server/functions/contacts.ts", () => ({ getContactDetail: vi.fn(), saveContact: vi.fn() }));
vi.mock("../server/functions/bankverbindungen.ts", () => ({ getBankverbindungAuswahl: vi.fn() }));
vi.mock("../server/functions/markenprofile.ts", () => ({ getMarkenprofilAuswahl: vi.fn() }));

/*
 * Kategorie je Position (#355, #2875): Eine Fläche gibt es bei Miete und häuslichem Arbeitszimmer (`flaecheIssues` in
 * `packages/core`, wie am Beleg). Der Hinweis gehört an die sichtbare Position, nicht erst nach dem Speichern an die
 * ausgeblendete Entnahme, die das Formular gar nicht zeigt.
 */

const MIETE = "aaaaaaaa-1111-4111-8111-111111111111";
const ENTNAHME = "bbbbbbbb-2222-4222-8222-222222222222";
const HINWEIS =
  "Für Telefon gibt es keinen Privatanteil nach Fläche; möglich ist er nur bei Miete für Geschäftsräume und beim häuslichen Arbeitszimmer. Entferne die Zeile.";

const zustand: DauerbelegState = {
  name: "Büromiete Hafenstraße",
  supplierName: "Hafen Immobilien",
  supplierUstId: "",
  supplierContactId: null,
  reference: "",
  payment: "bank",
  note: "",
  recurrence: "P1M",
  nextDate: "2026-09-01",
  anchorDay: "01",
  anchorDayManuell: false,
  startDate: "",
  endDate: "",
  dueDays: "3",
  laufzeit: { minTermEnd: "", renewalMonths: "", noticeCount: "", noticeUnit: "M" },
};

/** Eine Position mit dem ganzen Betrag in `kategorie`, darunter die Entnahme nach Fläche */
const mitFlaeche = (kategorie: string) =>
  dauerbelegErrors(
    zustand,
    [
      { ...betragszeileAus(1, 1900, 100_000, 19_000, false, false), category: kategorie, zeilenKey: MIETE },
      {
        ...betragszeileAus(2, 1900, 0, 0, true, false),
        category: "privatentnahme",
        zeilenKey: ENTNAHME,
        parentKey: MIETE,
        flaeche: { business: "14,77", total: "80,42" },
      },
    ],
    "ausweis",
    false,
    119_000,
    false,
  );

describe("Kategorie je Position (#355, #2875)", () => {
  it("markiert den doppelten Satz in derselben Kategorie, nicht in einer anderen", () => {
    const amounts = ["telefon", "telefon", "internet"].map((category, i) => ({
      ...betragszeileAus(i + 1, 1900, 1000, 190, false, false),
      category,
    }));
    const fehler = dauerbelegErrors(zustand, amounts, "ausweis", false, 3570, false);
    expect(fehler["satz-2"]).toBe("Diesen Satz gibt es schon in einer Zeile darüber.");
    expect(fehler["satz-3"]).toBeNull();
  });

  it("eine Position ohne Kategorie meldet sich an ihrem Feld", () => {
    const amounts = [
      { ...betragszeileAus(1, 1900, 1000, 190, false, false), category: "telefon" },
      { ...betragszeileAus(2, 1900, 1000, 190, false, false), category: null },
    ];
    const fehler = dauerbelegErrors(zustand, amounts, "ausweis", false, 2380, false);
    expect(fehler["kategorie-1"]).toBeNull();
    expect(fehler["kategorie-2"]).toBe("Wähle die Kategorie.");
    expect(fehler).not.toHaveProperty("category");
  });

  it("eine Fläche an einer Telefonposition meldet sich an der sichtbaren Position", () => {
    expect(mitFlaeche("telefon")["flaeche-2"]).toBe(HINWEIS);
  });

  it.each(["miete", "arbeitszimmer"])("bei %s bleibt die Fläche ohne Fehler", (kategorie) => {
    expect(mitFlaeche(kategorie)["flaeche-2"]).toBeNull();
  });
});

describe("Lieferant: Länge wie auf dem Server (#355)", () => {
  const fehler = (supplierName: string) =>
    dauerbelegErrors(
      { ...zustand, supplierName },
      [{ ...betragszeileAus(1, 1900, 10_000, 1_900, false, false), category: "miete" }],
      "ausweis",
      false,
      11_900,
      false,
    ).supplier;

  it("meldet einen Namen über 200 Zeichen am Feld, statt erst beim Speichern", () => {
    expect(fehler("x".repeat(201))).toBe("Der Name hat höchstens 200 Zeichen.");
  });

  it("lässt 200 Zeichen und Leerzeichen am Rand durch", () => {
    expect(fehler(` ${"x".repeat(200)} `)).toBeNull();
  });
});

/* Vertragsbeginn („gilt ab“) im Formular (#3274) */

const termineHtml = (felder: Partial<DauerbelegState>, isNew = false) =>
  renderToStaticMarkup(
    createElement(() =>
      DauerbelegTermine({
        v: { ...zustand, ...felder },
        set: () => {},
        error: () => undefined,
        isNew,
        onTerminUngueltig: () => {},
        onEndeUngueltig: () => {},
        onStartUngueltig: () => {},
      }),
    ),
  );

const HINWEIS_VOR_BEGINN = "Der nächste Beleg liegt vor dem Vertragsbeginn.";

describe("Vertragsbeginn (gilt ab) im Formular (#3274)", () => {
  it("zeigt das Feld mit dem Wert, beim Anlegen mit dem ersten Termin vorbelegt", () => {
    const html = termineHtml({ nextDate: "2026-09-01", startDate: "2026-09-01" }, true);
    expect(html).toContain("Vertragsbeginn (gilt ab, optional)");
    expect(html).toContain('name="startDate"');
    expect(html).toContain('value="01.09.2026"');
    // Leer erlaubt: kein Pflichtfeld
    expect(html.match(/name="startDate"[^>]*/)?.[0] ?? "").not.toContain("required");
  });

  it("meldet einen Beginn nach dem Ende am Feld, nicht am Ende", () => {
    const amounts = [{ ...betragszeileAus(1, 1900, 10_000, 1_900, false, false), category: "miete" }];
    const fehler = dauerbelegErrors({ ...zustand, startDate: "2027-01-01", endDate: "2026-12-31" }, amounts, "ausweis", false, 10_000, false);
    expect(fehler.startDate).toBe("Der Vertragsbeginn liegt nach dem Ende.");
    expect(fehler.endDate).toBeNull();
    // Mit Ende nach dem Beginn ist es in Ordnung
    expect(dauerbelegErrors({ ...zustand, startDate: "2026-12-01", endDate: "2026-12-31" }, amounts, "ausweis", false, 10_000, false).startDate).toBeNull();
  });

  it("die Mindestlaufzeit endet nicht vor dem Beginn (#4050)", () => {
    const fehlerAm = (minTermEnd: string) =>
      dauerbelegErrors({ ...zustand, startDate: "2027-05-01", laufzeit: { ...zustand.laufzeit, minTermEnd, noticeCount: "3" } }, [], "ausweis", false, 0, false)
        .minTermEnd;
    expect(fehlerAm("2027-04-30")).toBe("Die Mindestlaufzeit endet vor dem Vertragsbeginn. Prüfe beide Tage.");
    expect(fehlerAm("2027-05-01")).toBeNull();
  });

  it("nennt einen Termin vor dem Vertragsbeginn als Hinweis, nicht als Fehler", () => {
    const html = termineHtml({ nextDate: "2026-09-01", startDate: "2026-10-01" });
    expect(html).toContain(HINWEIS_VOR_BEGINN);
    const amounts = [{ ...betragszeileAus(1, 1900, 10_000, 1_900, false, false), category: "miete" }];
    expect(dauerbelegErrors({ ...zustand, nextDate: "2026-09-01", startDate: "2026-10-01" }, amounts, "ausweis", false, 10_000, false).startDate).toBeNull();
  });

  it("ohne Termin vor dem Beginn kein Hinweis", () => {
    expect(termineHtml({ nextDate: "2026-10-01", startDate: "2026-10-01" })).not.toContain(HINWEIS_VOR_BEGINN);
    expect(termineHtml({ nextDate: "2026-10-01", startDate: "" })).not.toContain(HINWEIS_VOR_BEGINN);
  });
});

/* Ankertag im Formular (#3390) */

describe("Ankertag im Formular (#3390)", () => {
  it("zeigt das Feld mit dem Wert, beim Anlegen wie beim Ändern", () => {
    const html = termineHtml({ anchorDay: "18" }, true);
    expect(html).toContain("Ankertag");
    expect(html).toContain('name="anchorDay"');
    expect(html).toContain('value="18"');
    expect(termineHtml({ anchorDay: "31" })).toContain('value="31"');
  });

  it("blendet das Feld bei Wochen-Intervall aus: Es hätte dort keine Wirkung", () => {
    for (const recurrence of ["P1W", "P2W", "P4W"] as const) {
      const html = termineHtml({ recurrence });
      expect(html).not.toContain("Ankertag");
      expect(html).not.toContain('name="anchorDay"');
    }
  });

  it("verlangt das Intervall, wenn die Rechnung keinen Zeitraum nannte (#4479)", () => {
    const html = termineHtml({ recurrence: "" });
    expect(html).toContain("Bitte wählen");
    // Ohne Intervall gibt es noch keine Folgetermine
    expect(html).not.toContain("Die nächsten Termine");
    const amounts = [{ ...betragszeileAus(1, 1900, 10_000, 1_900, false, false), category: "miete" }];
    const fehler = (recurrence: DauerbelegState["recurrence"]) =>
      dauerbelegErrors({ ...zustand, recurrence }, amounts, "ausweis", false, 11_900, false).recurrence;
    expect(fehler("")).toBe("Wähle, wie oft die Rechnung kommt.");
    expect(fehler("P1Y")).toBeNull();
  });

  it("meldet ungültige Anker 0 und 32 am Feld, gültige 1 bis 31 nicht", () => {
    const amounts = [{ ...betragszeileAus(1, 1900, 10_000, 1_900, false, false), category: "miete" }];
    const fehler = (anchorDay: string, recurrence: DauerbelegState["recurrence"] = "P1M") =>
      dauerbelegErrors({ ...zustand, anchorDay, recurrence }, amounts, "ausweis", false, 11_900, false).anchorDay;
    expect(fehler("0")).toBe("Trag einen Tag von 1 bis 31 ein.");
    expect(fehler("32")).toBe("Trag einen Tag von 1 bis 31 ein.");
    expect(fehler("")).toBe("Trag einen Tag von 1 bis 31 ein.");
    expect(fehler("18,5")).toBe("Trag einen Tag von 1 bis 31 ein.");
    for (const tag of ["1", "18", "31"]) expect(fehler(tag)).toBeNull();
  });

  it("bei Wochen sperrt das ausgeblendete Feld das Speichern nicht", () => {
    const amounts = [{ ...betragszeileAus(1, 1900, 10_000, 1_900, false, false), category: "miete" }];
    expect(dauerbelegErrors({ ...zustand, anchorDay: "0", recurrence: "P1W" }, amounts, "ausweis", false, 11_900, false).anchorDay).toBeNull();
  });

  it("schickt bei Wochen den Tag des Termins statt eines ausgeblendeten, ungültigen Ankertags", () => {
    // Monatlich „40“ getippt, dann auf wöchentlich gestellt: Das Feld ist weg, der Server nähme 40 nicht an (1–31)
    const werte = (felder: Partial<DauerbelegState> & Pick<DauerbelegValues, "recurrence">) =>
      formularWerte({ ...zustand, nextDate: "2026-09-23", ...felder }, [], [], "ausweis").anchorDay;
    expect(werte({ recurrence: "P1W", anchorDay: "40", anchorDayManuell: true })).toBe(23);
    expect(werte({ recurrence: "P2W", anchorDay: "", anchorDayManuell: true })).toBe(23);
    expect(werte({ recurrence: "P1M", anchorDay: "18", anchorDayManuell: true })).toBe(18);
  });
});

describe("Sichtcheck vor dem Speichern (#3386)", () => {
  it("fragt bei Treffern und speichert noch nicht", async () => {
    const speichern = vi.fn(async () => {});
    const fragen = vi.fn();
    const treffer = [{ id: "beleg-1", name: "Nordlicht Energie" }];
    await sichtcheckVorSpeichern(treffer, speichern, fragen);
    expect(fragen).toHaveBeenCalledWith(treffer);
    expect(speichern).not.toHaveBeenCalled();
  });

  it("speichert ohne Treffer sofort und fragt nicht", async () => {
    const speichern = vi.fn(async () => {});
    const fragen = vi.fn();
    await sichtcheckVorSpeichern([], speichern, fragen);
    expect(speichern).toHaveBeenCalledTimes(1);
    expect(fragen).not.toHaveBeenCalled();
  });
});

describe("Sichtcheck-Rückfrage (#3386)", () => {
  it("nennt den Text, das betroffene Original und verdrahtet Abbrechen und Trotzdem speichern", () => {
    const onSpeichern = vi.fn();
    const onAbbrechen = vi.fn();
    const dialog = SichtcheckRueckfrage({ treffer: [{ id: "beleg-1", name: "Nordlicht Energie" }], onSpeichern, onAbbrechen });
    const props = dialog.props as {
      open: boolean;
      title: string;
      confirmLabel: string;
      onConfirm: () => void;
      onClose: () => void;
      children: Parameters<typeof renderToStaticMarkup>[0];
    };
    expect(props).toMatchObject({
      open: true,
      title: "Dieser Beleg wird Vorlagegrundlage und danach gesperrt — jetzt sichten/korrigieren?",
      confirmLabel: "Trotzdem speichern",
    });
    const text = renderToStaticMarkup(props.children);
    expect(text).toContain("Nordlicht Energie");
    expect(text).toContain("In Vorlage übernommen");
    props.onConfirm();
    expect(onSpeichern).toHaveBeenCalledTimes(1);
    props.onClose();
    expect(onAbbrechen).toHaveBeenCalledTimes(1);
  });
});

// „Als Vorlage anlegen“ (#2805): Passt der Satz des Belegs nicht, steht die leere Position auf 0 %. Trüge man nur den Betrag
// ein, entstünde still eine Vorlage ohne Vorsteuer, obwohl der Beleg Umsatzsteuer ausweist
describe("Steuersatz noch zu wählen, wenn der Beleg Umsatzsteuer ausweist (#2805)", () => {
  const fehler = { "satz-1": null, "netto-1": null };
  const amounts = [betragszeileAus(1, 0, 10_000, 0, false, false)];
  it("hält am Satz der ersten Position an, solange keine Steuer eingetragen ist", () => {
    expect(mitSatzWahl(fehler, amounts, "ausweis", 0)).toEqual({
      ...fehler,
      "satz-1": "Wähle den Satz oder oben „Nicht ausgewiesen“.",
    });
  });
  it("nicht mehr mit Steuer oder mit „Nicht ausgewiesen“", () => {
    expect(mitSatzWahl(fehler, amounts, "ausweis", 1900)).toBe(fehler);
    expect(mitSatzWahl(fehler, amounts, "keine", 0)).toBe(fehler);
  });
});
