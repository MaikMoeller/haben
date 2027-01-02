import { initial, kontext, kunde, stufe } from "./test-invoice-editor-daten.ts";
import { lineWithArticle } from "../lib/artikel-position.ts";
import { emptyLine } from "../lib/editor-lines.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Steuerwahl und Kundenwechsel im Rechnungseditor (#4588, #2512). Ohne DOM spielt eine kleine Hook-Laufzeit React nach: Updates eines Hooks werden
 * wie in React der Reihe nach angewandt, eine Funktion auf den Stand davor, ein Wert ersetzt ihn.
 */

const laufzeit = vi.hoisted(() => {
  const slots: { value: unknown; queue: unknown[] }[] = [];
  let index = 0;
  return {
    slots,
    beginne() {
      index = 0;
    },
    useState(init: unknown) {
      const i = index++;
      if (!slots[i]) slots[i] = { value: typeof init === "function" ? (init as () => unknown)() : init, queue: [] };
      const slot = slots[i]!;
      return [slot.value, (update: unknown) => slot.queue.push(update)];
    },
    useRef(init: unknown) {
      const i = index++;
      if (!slots[i]) slots[i] = { value: { current: init }, queue: [] };
      return slots[i]!.value;
    },
    anwenden() {
      let geaendert = false;
      for (const slot of slots) {
        for (const update of slot.queue.splice(0)) {
          slot.value = typeof update === "function" ? (update as (prev: unknown) => unknown)(slot.value) : update;
          geaendert = true;
        }
      }
      return geaendert;
    },
  };
});

vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: laufzeit.useState,
  useRef: laufzeit.useRef,
  useCallback: (fn: unknown) => fn,
  useMemo: (fn: () => unknown) => fn(),
  useEffect: () => {},
  useLayoutEffect: () => {},
}));
vi.mock("react-dom", () => ({ flushSync: (fn: () => void) => fn() }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: async () => {} }) }));

const { useInvoiceEditorState } = await import("./use-invoice-editor-state.ts");
const { useInvoiceEditorFigures } = await import("./use-invoice-editor-figures.ts");

/** Die Hooks laufen hier in der nachgespielten Laufzeit, nicht in React; ohne „use“ im Namen gilt die Hook-Regel nicht für sie */
const editorZustand = useInvoiceEditorState;
const editorZahlen = useInvoiceEditorFigures;

function render(mehr: { kleinunternehmer?: boolean; kleinunternehmerStand?: object; initial?: object; id?: string; kind?: string } = {}) {
  laufzeit.beginne();
  const state = editorZustand({
    kontext: { ...kontext, kleinunternehmer: mehr.kleinunternehmer ?? false, kleinunternehmerStand: mehr.kleinunternehmerStand },
    kind: mehr.kind ?? "rechnung",
    ...(mehr.id ? { entwurf: { id: mehr.id } } : {}),
    initial: { ...initial, ...mehr.initial },
  } as never);
  return { ...state, ...editorZahlen(state) };
}

/** Neuer Entwurf, vorher etwas im Editor tun, einmal den Kunden wählen, dann den Stand nach allen Updates lesen */
function nachKundenwahl(contactId: string, vorher?: (editor: ReturnType<typeof render>) => void) {
  laufzeit.slots.length = 0;
  if (vorher) {
    vorher(render());
    laufzeit.anwenden();
  }
  render().chooseContact(contactId);
  laufzeit.anwenden();
  const editor = render();
  return { language: editor.language, taxTreatment: editor.taxTreatment, lines: editor.lines };
}

describe("Rechnungseditor: Kundenwechsel im neuen Entwurf (#2512)", () => {
  it("ein englischer Kunde übersetzt die Artikelposition weiterhin (#2150)", () => {
    const stand = nachKundenwahl("london");
    expect(stand.language).toBe("en");
    expect(stand.lines[0]).toMatchObject({ description: "Training", detail: "One day on site" });
  });

  it("die Vorgabe § 13b setzt Behandlung und 0 %", () => {
    const stand = nachKundenwahl("bau");
    expect(stand.taxTreatment).toBe("bauleistung_13b");
    expect(stand.lines[0]).toMatchObject({ taxRate: 0 });
  });

  it("selbst gewählte Umsatzsteuer bleibt beim Kundenwechsel", () => {
    expect(nachKundenwahl("bau", (e) => e.chooseTreatment("regulaer")).taxTreatment).toBe("regulaer");
  });

  it("auch ein selbst geänderter Hinweis oder geänderte Angaben halten die Umsatzsteuer fest", () => {
    expect(nachKundenwahl("bau", (e) => e.chooseExemptionReason("Eigener Hinweis")).taxTreatment).toBe("regulaer");
    expect(
      nachKundenwahl("bau", (e) => e.chooseTaxDetails({ exemption: null, ancillary: null, foreignPlace: null, assetDisposal: false } as never)).taxTreatment,
    ).toBe("regulaer");
  });
});

/** Neuer Entwurf; jeder Schritt rendert neu und wendet alle Updates an */
function editorSchritte(mehr: Parameters<typeof render>[0] = {}) {
  laufzeit.slots.length = 0;
  return (tun: (editor: ReturnType<typeof render>) => void = () => {}) => {
    tun(render(mehr));
    laufzeit.anwenden();
    return render(mehr);
  };
}

describe.each(["rechnung", "angebot"])("%s: manuelle Steuerwahl (#4588)", (kind) => {
  it("stellt 19 % und 7 % samt Gesamtbetrag nach Reverse Charge wieder her", () => {
    const lines = [
      { ...initial.lines[0], description: "Beratung", unitPrice: 100_000, taxRate: 1900 },
      { ...initial.lines[0], description: "Fachbuch", unitPrice: 10_000, taxRate: 700 },
    ];
    const schritt = editorSchritte({ kind, initial: { lines } });
    expect(schritt().previewGross).toBe(129_700);
    const ohne = schritt((e) => e.chooseTreatment("reverse_charge"));
    expect(ohne.parsed.map((line) => line.taxRate)).toEqual([0, 0]);
    for (const line of ohne.parsed) expect(line).not.toHaveProperty("regularTaxRate");
    expect(ohne.previewGross).toBe(110_000);
    const wieder = schritt((e) => e.chooseTreatment("regulaer"));
    expect(wieder.parsed.map((line) => line.taxRate)).toEqual([1900, 700]);
    expect(wieder.previewGross).toBe(129_700);
  });

  it("behält den Nullsteuersatz und 7 % auch über mehrere Wechsel und verschobene Positionen", () => {
    const lines = [0, 700].map((taxRate) => ({ ...initial.lines[0], taxRate }));
    const schritt = editorSchritte({ kind, initial: { lines } });
    schritt((e) => e.chooseTreatment("reverse_charge"));
    schritt((e) => e.setLines(([erste, zweite]) => [zweite!, erste!, emptyLine("Std.", 0)]));
    const frei = schritt((e) => e.chooseTreatment("steuerfrei"));
    expect(frei.parsed.map((line) => line.taxRate)).toEqual([0, 0, 0]);
    const wieder = schritt((e) => e.chooseTreatment("regulaer"));
    expect(wieder.parsed.map((line) => line.taxRate)).toEqual([700, 0, 1900]);
  });

  it("beginnt nach dem Öffnen eines Entwurfs ohne Steuerausweis bei 19 %", () => {
    const lines = [{ ...initial.lines[0], taxRate: 0 }];
    const schritt = editorSchritte({ kind, id: "e1", initial: { taxTreatment: "reverse_charge", lines } });
    expect(schritt((e) => e.chooseTreatment("regulaer")).parsed[0]?.taxRate).toBe(1900);
  });

  function artikelEinsetzen(taxRate: number) {
    const artikel = { ...kontext.articles[0]!, taxRate, priceIncludesTax: false, arbeitskosten: false, arbeitsanteil: null };
    return (e: ReturnType<typeof render>) => e.setLines((prev) => prev.map((line) => lineWithArticle(line, artikel, "", "de", null, e.fixedRate)));
  }

  it("holt nach zwei Kundenwechseln keinen veralteten Artikelsatz zurück", () => {
    const schritt = editorSchritte({ kind });
    schritt((e) => e.chooseContact("bau"));
    schritt(artikelEinsetzen(700));
    expect(schritt((e) => e.chooseContact("kurz")).parsed[0]?.taxRate).toBe(1900);
    schritt(artikelEinsetzen(1900));
    schritt((e) => e.chooseContact("bau"));
    expect(schritt((e) => e.chooseTreatment("regulaer")).parsed[0]?.taxRate).toBe(1900);
  });

  it("nach einer Kundenvorgabe bringt nur der manuelle Wechsel den früheren Satz zurück", () => {
    const schritt = editorSchritte({ kind });
    schritt(artikelEinsetzen(700));
    expect(schritt((e) => e.chooseContact("bau")).parsed[0]?.taxRate).toBe(0);
    expect(schritt((e) => e.chooseTreatment("regulaer")).parsed[0]?.taxRate).toBe(700);
  });

  it("nimmt nach dem Austausch der Position den Satz des neuen Artikels", () => {
    const schritt = editorSchritte({ kind });
    schritt((e) => e.chooseTreatment("reverse_charge"));
    const ersetzt = schritt(artikelEinsetzen(700));
    expect(ersetzt.parsed[0]?.taxRate).toBe(0);
    expect(schritt((e) => e.chooseTreatment("regulaer")).parsed[0]?.taxRate).toBe(700);
  });
});

it("eine Kaution bleibt auch beim Wechsel der Steuer ohne Umsatzsteuer", () => {
  const lines = [{ ...initial.lines[0], taxRate: 0, kaution: true }];
  const schritt = editorSchritte({ initial: { lines } });
  schritt((e) => e.chooseTreatment("reverse_charge"));
  expect(schritt((e) => e.chooseTreatment("regulaer")).parsed[0]).toMatchObject({ kaution: true, taxRate: 0 });
});

describe("Rechnungseditor: Privatkunde im EU-Ausland (#3656)", () => {
  const digital = {
    exemption: null,
    ancillary: null,
    foreignPlace: null,
    assetDisposal: false,
    euConsumer: { isPrivateCustomer: true, supplyKind: "electronic_or_distance" },
  };
  it("fragt nach der Wahl eines Kunden in Österreich und klappt die Steuer dafür auf", () => {
    const schritt = editorSchritte();
    expect(schritt().euKunde).toBeNull();
    expect(schritt().abschnitt("steuer").offen).toBe(false);
    const editor = schritt((e) => e.chooseContact("wien"));
    expect(editor.euKunde).toEqual({ land: "AT", offen: true, ohneSchwelle: false });
    expect(editor.abschnitt("steuer").offen).toBe(true);
  });

  it("öffnet die Steuer eines gespeicherten Entwurfs nur, solange die Antwort fehlt", () => {
    expect(editorSchritte({ id: "r1", initial: { contactId: "wien" } })().abschnitt("steuer").offen).toBe(true);
    expect(editorSchritte({ id: "r1", initial: { contactId: "wien", taxDetails: digital } })().abschnitt("steuer").offen).toBe(false);
  });

  it("verwirft die Antwort beim Kundenwechsel und behält eine selbst gewählte Umsatzsteuer", () => {
    const schritt = editorSchritte();
    schritt((e) => e.chooseContact("wien"));
    schritt((e) => e.chooseTreatment("steuerfrei"));
    expect(schritt((e) => e.chooseTaxDetails(digital as never)).euKunde?.offen).toBe(false);
    const editor = schritt((e) => e.chooseContact("lyon"));
    expect(editor.euKunde).toEqual({ land: "FR", offen: true, ohneSchwelle: false });
    expect(editor.taxDetails).not.toHaveProperty("euConsumer");
    expect(editor.taxTreatment).toBe("steuerfrei");
  });

  it("hält mit der Antwort allein die Umsatzsteuer nicht fest", () => {
    const schritt = editorSchritte();
    schritt((e) => e.chooseContact("wien"));
    schritt((e) => e.chooseTaxDetails(digital as never));
    expect(schritt((e) => e.chooseContact("bau")).taxTreatment).toBe("bauleistung_13b");
  });

  it("fragt im Angebot und bei Kleinunternehmern nicht", () => {
    expect(editorSchritte({ kind: "angebot", initial: { contactId: "wien" } })().euKunde).toBeNull();
    expect(editorSchritte({ kleinunternehmer: true, initial: { contactId: "wien", taxTreatment: "kleinunternehmer" } })().euKunde).toBeNull();
  });
});

describe("Rechnungseditor: Vorgabe passt nach dem Wechsel zur Kleinunternehmerregelung nicht mehr (#3502)", () => {
  const klein = {
    kleinunternehmer: true,
    initial: { taxTreatment: "kleinunternehmer", lines: [{ ...initial.lines[0], taxRate: 0 }] },
  };
  /** Wie nachKundenwahl, als Kleinunternehmer */
  function alsKleinunternehmer(contactId: string, mehr: Parameters<typeof render>[0] = klein) {
    laufzeit.slots.length = 0;
    render(mehr).chooseContact(contactId);
    laufzeit.anwenden();
    return render(mehr);
  }

  it("die Rechnung nimmt § 19 mit 0 % und nennt, dass die Vorgabe nicht gilt", () => {
    const editor = alsKleinunternehmer("bau");
    expect(editor.taxTreatment).toBe("kleinunternehmer");
    expect(editor.lines[0]).toMatchObject({ taxRate: 0 });
    expect(editor.vorgabeHinweis).toContain("gilt nicht, weil du die Kleinunternehmerregelung nutzt");
  });

  it("auch bei einer Leistung vor dem Wechsel, denn die Vorgabe wird dort ebenso wenig übernommen", () => {
    const editor = alsKleinunternehmer("bau", {
      kleinunternehmer: true,
      kleinunternehmerStand: { aenderungen: [{ date: "2026-01-01", value: true, ab: true }], aktuell: true },
      initial: { ...klein.initial, serviceFrom: "2025-12-01", serviceTo: "2025-12-15" },
    });
    expect(editor.kleinunternehmerAmLeistungstag).toBe(false);
    expect(editor.taxTreatment).toBe("kleinunternehmer");
    expect(editor.vorgabeHinweis).toContain("gilt nicht");
  });

  it("ohne Hinweis bei einem Kunden ohne Vorgabe, bei passender Vorgabe und nach eigener Wahl der Umsatzsteuer", () => {
    expect(alsKleinunternehmer("london").vorgabeHinweis).toBeUndefined();
    expect(alsKleinunternehmer("bau", {}).vorgabeHinweis).toBeUndefined();
    alsKleinunternehmer("bau").chooseTreatment("steuerfrei");
    laufzeit.anwenden();
    expect(render(klein).vorgabeHinweis).toBeUndefined();
  });
});

describe.each(["rechnung", "angebot"])("Editor (%s): Ansprechpartner beim Kundenwechsel (#3880)", (kind) => {
  const waehle = (tun: (editor: ReturnType<typeof render>) => void) => {
    tun(render({ kind }));
    laufzeit.anwenden();
    return render({ kind }).contactPersonId;
  };

  beforeEach(() => {
    laufzeit.slots.length = 0;
  });

  it("wählt den Standard des Kunden, ohne Standard wie bisher nur den einzigen", () => {
    expect(["lang", "kurz", "skonto", "london"].map((id) => waehle((e) => e.chooseContact(id)))).toEqual(["buchhaltung", "", "allein", ""]);
  });

  it.each(["einkauf", ""])("lässt sich danach auf „%s“ stellen; derselbe Kunde noch einmal setzt das nicht zurück", (wahl) => {
    expect(waehle((e) => e.chooseContact("lang"))).toBe("buchhaltung");
    expect(waehle((e) => e.setContactPersonId(wahl))).toBe(wahl);
    expect(waehle((e) => e.chooseContact("lang"))).toBe(wahl);
  });
});

describe.each(["rechnung", "angebot"])("Editor (%s): Bestellung und Vertrag beim Kundenwechsel (#688)", (kind) => {
  /** Gespeicherter Entwurf mit der Vorgabe eines Kunden, den die Auswahl nicht mehr anbietet, und einer eigenen Bestellnummer */
  const archiviert = {
    kind,
    id: "e1",
    initial: {
      contactId: "archiv",
      gespeicherterKunde: { id: "archiv", contractReference: "RV-A" },
      buyerOrderReference: "Abruf 17",
      contractReference: "RV-A",
    },
  };
  const nach = (contactId: string) => {
    render(archiviert).chooseContact(contactId);
    laufzeit.anwenden();
    return render(archiviert).references;
  };

  beforeEach(() => {
    laufzeit.slots.length = 0;
  });

  it("auch von einem archivierten Kunden kommt keine Vorgabe mit, eine eigene Nummer bleibt", () => {
    expect(nach("rahmen")).toMatchObject({ buyerOrderReference: "Abruf 17", contractReference: "RV-B" });
    expect(nach("london")).toMatchObject({ buyerOrderReference: "Abruf 17", contractReference: "" });
  });
});

describe("Rechnungseditor: Zahlungsziel beim Kundenwechsel (#2585)", () => {
  /** Neuer Entwurf mit Ziel und Skonto nach jedem Schritt; `schritt` rendert neu und wendet alle Updates an */
  function entwurf(mehr: Parameters<typeof render>[0] = {}) {
    laufzeit.slots.length = 0;
    const schritt = (tun: (editor: ReturnType<typeof render>) => void) => {
      tun(render(mehr));
      laufzeit.anwenden();
      const { paymentTermDays, skonto } = render(mehr);
      return { ziel: paymentTermDays, fristen: skonto.stufen.map((s) => s.days) };
    };
    return { schritt, waehle: (id: string, saved?: object) => schritt((e) => e.chooseContact(id, saved as never)) };
  }

  it("folgt dem Kunden mit seinem Skonto, ein Kunde ohne eigenes Ziel bringt das aus den Firmendaten zurück", () => {
    const { waehle } = entwurf();
    expect(waehle("lang")).toEqual({ ziel: "60", fristen: [14, 45] });
    expect(waehle("kurz")).toEqual({ ziel: "7", fristen: [] });
    expect(waehle("london")).toEqual({ ziel: "14", fristen: [10] });
    expect(waehle("skonto")).toEqual({ ziel: "14", fristen: [] });
  });

  it("auch von „Rechnung schreiben“ am Kontakt aus: Der Entwurf beginnt mit 60 Tagen, der nächste Kunde hat 14", () => {
    const { waehle } = entwurf({ initial: { contactId: "lang", paymentTermDays: 60 } });
    expect(waehle("london")).toEqual({ ziel: "14", fristen: [10] });
  });

  it("selbst eingetragen bleibt es, das Skonto des Kunden richtet sich danach", () => {
    const { schritt, waehle } = entwurf();
    schritt((e) => e.choosePaymentTerm("30"));
    expect(waehle("lang")).toEqual({ ziel: "30", fristen: [14] });
  });

  it("ein geleertes Kundenfeld bringt Ziel und Skonto der Firmendaten zurück, keine Stufe bleibt länger als das Ziel", () => {
    const { schritt, waehle } = entwurf();
    waehle("lang");
    expect(waehle("")).toEqual({ ziel: "14", fristen: [10] });
    // Selbst eingetragen bleibt das Ziel, und mit ihm das Skonto, das schon daran gemessen ist
    schritt((e) => e.choosePaymentTerm("30"));
    waehle("lang");
    expect(waehle("")).toEqual({ ziel: "30", fristen: [14] });
  });

  it("ein ungültig eingetragenes Ziel lässt die Skontostufen des Kunden stehen", () => {
    const { schritt, waehle } = entwurf();
    schritt((e) => e.choosePaymentTerm("abc"));
    expect(waehle("lang")).toEqual({ ziel: "abc", fristen: [14, 45] });
  });

  it("ein gespeicherter Entwurf behält sein Ziel", () => {
    expect(entwurf({ id: "e1", initial: { contactId: "london", paymentTermDays: 21 } }).waehle("lang")).toEqual({ ziel: "21", fristen: [14] });
  });

  it("ein im Dialog angelegter Kunde bringt sein Ziel mit", () => {
    expect(entwurf().waehle("neu", { ...kunde("neu", { paymentTermDays: 45, skonto: [stufe(30, 200)] }) })).toEqual({ ziel: "45", fristen: [30] });
  });

  it("ein Angebot hat kein Zahlungsziel und bekommt keins", () => {
    expect(entwurf({ kind: "angebot", initial: { paymentTermDays: 0 } }).waehle("lang")).toEqual({ ziel: "0", fristen: [] });
  });
});
