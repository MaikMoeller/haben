import { keineKontaktVorgabe, kontaktSteuerVorgabe, TAX_TREATMENTS, type TaxTreatment } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Contact, ContactInput } from "../server/modules/stammdaten/index.ts";
import { steuerVorgabeGruppen, steuerVorgabeHinweis, steuerVorgabeKurz } from "./ContactSteuerVorgabe.tsx";
import { initialValues } from "./ContactForm.tsx";
import { kontaktEingaben } from "./contact-form-eingaben.ts";
import { ContactWeitereAngaben, feldFehler, type KontaktWeitereWerte, kontaktWeitereKurz, weitereAngabenFeld } from "./ContactWeitereAngaben.tsx";

// ContactForm importiert Server-Funktionen, die ohne Env-Variablen beim Laden scheitern; initialValues braucht keinen Server
vi.mock("../server/functions/contacts.ts", () => ({ saveContact: vi.fn(), findContactsByUstIdFn: vi.fn() }));

const leer: KontaktWeitereWerte = {
  debitorNr: "",
  kreditorNr: "",
  hourlyRate: "",
  leitwegId: "",
  unsereLieferantennummer: "",
  defaultFormat: "",
  ownSkonto: false,
  skonto: [],
};
const initial = {
  leitwegId: "991-01234-44",
  unsereLieferantennummer: "70815",
  debitorNr: 10050,
  hourlyRateCents: 9500,
  defaultFormat: "xrechnung-cii",
} as ContactInput;

function render(
  offen: boolean,
  mehr: { initial?: ContactInput; kleinunternehmer?: boolean; firmenZahlungsziel?: number; skonto?: { percent: string; days: string }[] } = {},
) {
  return renderToStaticMarkup(
    createElement(ContactWeitereAngaben, {
      initial: mehr.initial ?? initial,
      kleinunternehmer: mehr.kleinunternehmer,
      firmenZahlungsziel: mehr.firmenZahlungsziel,
      ownSkonto: mehr.skonto !== undefined,
      onOwnSkonto: () => {},
      skontoRows: (mehr.skonto ?? []).map((zeile, i) => ({ key: String(i), ...zeile })),
      onSkontoRows: () => {},
      offen,
      onOffen: () => {},
    }),
  );
}

describe("Weitere Angaben am Kontakt", () => {
  it("nennt in der Überschrift, was gesetzt ist, sonst was im Bereich steht", () => {
    expect(kontaktWeitereKurz(leer)).toBe(
      "optional: DATEV-Konten, Zahlungsziel, Skonto, Stundensatz, Leitweg-ID, Bestell- und Vertragsnummer, Unsere Lieferantennummer, Umsatzsteuer, Rechnungsformat",
    );
    expect(kontaktWeitereKurz({ ...leer, leitwegId: "991-01234-44", ownSkonto: true, skonto: [{ days: 10, percent: 200 }] })).toBe(
      "Leitweg-ID gesetzt · Skonto 2 % in 10 Tagen",
    );
    expect(kontaktWeitereKurz({ ...leer, debitorNr: " 10050 ", hourlyRate: "95,00", defaultFormat: "zugferd" })).toBe(
      "DATEV-Debitor 10050 · Stundensatz 95,00 € · Format ZUGFeRD",
    );
  });

  it("nennt Bestell- und Vertragsnummer des Kunden in der Überschrift und behält sie zugeklappt im Formular (#688)", () => {
    const referenzen = { buyerOrderReference: " 4500012345 ", contractReference: "RV-7" };
    expect(kontaktWeitereKurz({ ...leer, referenzen })).toBe("Bestellnummer 4500012345 · Vertrag RV-7");
    const html = render(false, { initial: { ...initial, ...referenzen } });
    expect(html).toMatch(/name="buyerOrderReference"[^>]* value=" 4500012345 "/);
    expect(html).toMatch(/name="contractReference"[^>]* value="RV-7"/);
  });

  it("nennt die Lieferantennummer beim Kunden (BT-29) in der Überschrift, wenn sie gesetzt ist", () => {
    expect(kontaktWeitereKurz({ ...leer, unsereLieferantennummer: " 4711 " })).toBe("Unsere Lieferantennummer 4711");
    expect(kontaktWeitereKurz({ ...leer, leitwegId: "991-01234-44", unsereLieferantennummer: "70815" })).toBe(
      "Leitweg-ID gesetzt · Unsere Lieferantennummer 70815",
    );
    expect(kontaktWeitereKurz({ ...leer, unsereLieferantennummer: "  " })).toContain("optional:");
  });

  it("nennt in der Überschrift auch die gespeicherte DATEV-Nummer einer abgewählten Rolle: Sie bleibt am Kontakt (#1439)", () => {
    const beide = { ...initial, debitorNr: 10050, kreditorNr: 70050 };
    const kopf = (rollen: Partial<ContactInput>) => /<summary.*?<\/summary>/s.exec(render(false, { initial: { ...beide, ...rollen } }))![0];
    for (const rollen of [
      { isCustomer: true, isSupplier: false },
      { isCustomer: false, isSupplier: true },
    ])
      expect(kopf(rollen)).toContain("DATEV-Debitor 10050 · DATEV-Kreditor 70050");
  });

  it("zeigt eigenes Skonto ohne Stufe als „ohne Skonto“ und krumme Sätze mit Komma", () => {
    expect(kontaktWeitereKurz({ ...leer, ownSkonto: true })).toBe("ohne Skonto");
    expect(
      kontaktWeitereKurz({
        ...leer,
        ownSkonto: true,
        skonto: [
          { days: 7, percent: 250 },
          { days: 30, percent: 100 },
        ],
      }),
    ).toBe("Skonto 2,50 % in 7 Tagen, 1 % in 30 Tagen");
  });

  it("ist zu, bis die Seite ihn aufklappt, und behält alle Felder samt Werten im Bereich", () => {
    const zu = render(false);
    expect(zu).not.toMatch(/<details[^>]* open/);
    expect(zu).toContain("Leitweg-ID gesetzt");
    for (const feld of ["debitorNr", "kreditorNr", "hourlyRateCents", "leitwegId", "unsereLieferantennummer", "defaultFormat"])
      expect(zu, feld).toContain(`name="${feld}"`);
    expect(zu).toContain('value="10050"');
    expect(zu).toContain('value="95,00"');
    expect(zu).toContain('value="991-01234-44"');
    expect(zu).toContain('value="70815"');
    expect(zu).toContain("Unsere Lieferantennummer 70815");
    expect(render(true)).toMatch(/<details[^>]* open/);
  });

  it("zeigt die Umsatzsteuer-Vorgabe nur mit Kleinunternehmer-Stand der Firma, samt versteckten Werten (#2512)", () => {
    // Ohne Stand (Dialog) fehlt das Feld; dann schickt das Formular nichts, und die Vorgabe bleibt
    expect(render(true)).not.toContain('name="taxTreatment"');
    const frei = render(true, { initial: { ...initial, taxTreatment: "steuerfrei", taxExemption: { number: "21" } }, kleinunternehmer: false });
    expect(frei).toContain('<input type="hidden" name="taxTreatment" value="steuerfrei"/>');
    expect(frei).toContain('name="taxExemption" value="{&quot;number&quot;:&quot;21&quot;}"');
    expect(frei).toContain("Umsatzsteuer Inland: Steuerfreie Leistung");
    const ohne = render(true, { kleinunternehmer: true });
    expect(ohne).toContain('<input type="hidden" name="taxTreatment" value=""/>');
    expect(ohne).toContain("wie in den Einstellungen");
  });

  it("zeigt eine schon gespeicherte, gesperrte Vorgabe als „wie in den Einstellungen“; Speichern lässt sie weg", () => {
    // So konnte es die API vor der Sperre speichern
    const gespeichert = { ...initial, id: "k1", taxTreatment: "nicht_steuerbar" } as unknown as Contact;
    const werte = initialValues(gespeichert, undefined);
    expect(werte.taxTreatment).toBeNull();
    expect(render(true, { initial: werte, kleinunternehmer: false })).toContain('<input type="hidden" name="taxTreatment" value=""/>');
    expect(initialValues({ ...gespeichert, taxTreatment: "bauleistung_13b" }, undefined).taxTreatment).toBe("bauleistung_13b");
  });

  it("nennt die Vorgabe in der Überschrift", () => {
    expect(kontaktWeitereKurz({ ...leer, steuer: steuerVorgabeKurz("bauleistung_13b") })).toBe(
      "Umsatzsteuer Inland: Bauleistung, Kunde schuldet die Steuer (Reverse Charge)",
    );
    expect(kontaktWeitereKurz({ ...leer, steuer: steuerVorgabeKurz("") })).toContain("optional:");
  });

  it("kennzeichnet eine Vorgabe, die nach dem Wechsel zur Kleinunternehmerregelung nicht mehr passt, und behält sie (#3502)", () => {
    const bau = { ...initial, taxTreatment: "bauleistung_13b" } as ContactInput;
    const vorher = render(true, { initial: bau, kleinunternehmer: false });
    expect(vorher).not.toContain("gilt nicht");
    const nachher = render(true, { initial: bau, kleinunternehmer: true });
    // In der Überschrift des Bereichs und im geschlossenen Feld
    expect(nachher.split("(gilt nicht) Inland: Bauleistung, Kunde schuldet die Steuer (Reverse Charge)")).toHaveLength(3);
    expect(nachher).toContain("gilt nicht, weil du die Kleinunternehmerregelung nutzt. Neue Belege beginnen ohne Umsatzsteuer.");
    expect(nachher).toContain('<input type="hidden" name="taxTreatment" value="bauleistung_13b"/>');
  });

  it("kennzeichnet auch § 19 nach dem Wechsel zur Regelbesteuerung; was passt, bleibt ohne Kennzeichnung (#3502)", () => {
    const klein = { ...initial, taxTreatment: "kleinunternehmer" } as ContactInput;
    expect(render(true, { initial: klein, kleinunternehmer: false })).toContain(
      "gilt nicht, weil du die Kleinunternehmerregelung nicht nutzt. Neue Belege beginnen mit Umsatzsteuer.",
    );
    expect(render(true, { initial: klein, kleinunternehmer: true })).not.toContain("gilt nicht");
    const frei = { ...initial, taxTreatment: "steuerfrei", taxExemption: { number: "21" } } as ContactInput;
    expect(render(true, { initial: frei, kleinunternehmer: true })).not.toContain("gilt nicht");
  });

  it("nennt den Grund genau dann, wenn die Vorgabe wegen der Kleinunternehmerregelung nicht übernommen wird (#3502)", () => {
    for (const kleinunternehmer of [true, false])
      for (const treatment of Object.keys(TAX_TREATMENTS) as TaxTreatment[]) {
        if (keineKontaktVorgabe(treatment)) continue;
        const uebernommen = kontaktSteuerVorgabe({ taxTreatment: treatment, taxExemption: null }, kleinunternehmer) !== null;
        expect(steuerVorgabeHinweis(treatment, kleinunternehmer) === undefined, `${treatment}, ${kleinunternehmer}`).toBe(uebernommen);
      }
    for (const leer of ["", null, undefined] as const) expect(steuerVorgabeHinweis(leer, true)).toBeUndefined();
  });

  it("sperrt für Kleinunternehmer, was § 19 ausschließt; „wie in den Einstellungen“ steht vorn", () => {
    const gesperrt = (kleinunternehmer: boolean) =>
      steuerVorgabeGruppen(kleinunternehmer)
        .flatMap((g) => g.options)
        .filter((o) => o.disabledReason)
        .map((o) => o.value);
    expect(steuerVorgabeGruppen(true)[0]!.options[0]).toMatchObject({ value: "", label: "wie in den Einstellungen" });
    expect(gesperrt(true)).toContain("bauleistung_13b");
    expect(gesperrt(true)).not.toContain("kleinunternehmer");
    expect(gesperrt(false).sort()).toEqual(["kleinunternehmer", "nicht_steuerbar"]);
  });

  it("sperrt Schadensersatz als Vorgabe und verspricht keinen Grund, den es am Kontakt nicht gibt", () => {
    const optionen = steuerVorgabeGruppen(false).flatMap((g) => g.options);
    const eintrag = (value: string) => optionen.find((o) => o.value === value);
    // Ein einzelner Vorgang ohne Leistungsaustausch, keine Vorgabe je Kunde; im Beleg bleibt er wählbar
    expect(eintrag("nicht_steuerbar")?.disabledReason).toMatch(/im Beleg/);
    // Den Grund bei „mit Vorsteuerabzug“ wählt man im Beleg; nur „steuerfrei“ hat am Kontakt eine Vorschrift darunter
    expect(eintrag("steuerfrei_vorsteuer")?.description).not.toMatch(/darunter/);
    expect(eintrag("steuerfrei_vorsteuer")?.description).toMatch(/im Beleg/);
    expect(eintrag("steuerfrei")?.description).toMatch(/darunter/);
  });

  it("stellt Umsatzsteuer und Befreiungsvorschrift über die volle Breite untereinander", () => {
    const frei = render(true, { initial: { ...initial, taxTreatment: "steuerfrei", taxExemption: { number: "21" } }, kleinunternehmer: false });
    // Im zweispaltigen Raster stünde die Vorschrift sonst links unter dem Feld davor statt unter „Umsatzsteuer“
    for (const label of ["Umsatzsteuer", "Befreiungsvorschrift"]) {
      expect(frei).toMatch(new RegExp(`<div class="field" style="grid-column:1 / -1;?"><label [^>]*>${label}</label>`));
    }
  });

  it("schreibt „1 Tag“ im Singular", () => {
    expect(kontaktWeitereKurz({ ...leer, ownSkonto: true, skonto: [{ days: 1, percent: 300 }] })).toBe("Skonto 3 % in 1 Tag");
  });

  it("erkennt das Feld im Bereich an `felder` des Fehlers, vom Server und aus dem Browser", () => {
    const vomServer = (...felder: string[]) => Object.assign(new Error("Meldung"), { felder });
    expect(weitereAngabenFeld(vomServer("debitorNr"))).toBe("debitorNr");
    expect(weitereAngabenFeld(vomServer("contact", "skonto", "days"))).toBe("skonto");
    expect(weitereAngabenFeld(vomServer("unsereLieferantennummer"))).toBe("unsereLieferantennummer");
    expect(weitereAngabenFeld(vomServer("contractReference"))).toBe("contractReference");
    expect(weitereAngabenFeld(feldFehler("hourlyRateCents", "Stundensatz fehlt"))).toBe("hourlyRateCents");
    // Auch ein Kontakt, dessen Name ein Stichwort trägt, trifft nicht das falsche Feld: Der Text zählt nicht
    expect(weitereAngabenFeld(Object.assign(new Error("Kreditor 70087 hat schon „Debitor Müller GmbH“."), { felder: ["kreditorNr"] }))).toBe("kreditorNr");
    for (const fehler of [vomServer("name"), vomServer(), new Error("Debitor: 10000 bis 69999"), null]) expect(weitereAngabenFeld(fehler)).toBeUndefined();
  });
});

describe("Zahlungsziel am Kontakt (#2585)", () => {
  it("steht in der Überschrift vor dem Skonto, auch 0 und 1", () => {
    expect(kontaktWeitereKurz({ ...leer, zahlungsziel: "30", ownSkonto: true, skonto: [{ days: 10, percent: 200 }] })).toBe(
      "Zahlungsziel 30 Tage · Skonto 2 % in 10 Tagen",
    );
    expect(kontaktWeitereKurz({ ...leer, zahlungsziel: "1" })).toBe("Zahlungsziel 1 Tag");
    expect(kontaktWeitereKurz({ ...leer, zahlungsziel: "0" })).toBe("Zahlungsziel 0 Tage");
    expect(kontaktWeitereKurz({ ...leer, zahlungsziel: " " })).toContain("optional:");
    // Was nicht gespeichert werden kann, steht nicht als gesetzt da
    expect(kontaktWeitereKurz({ ...leer, zahlungsziel: "abc" })).toContain("optional:");
  });

  it("das Feld zeigt den gespeicherten Wert, leer nennt es das Ziel aus den Einstellungen", () => {
    expect(render(true, { initial: { ...initial, paymentTermDays: 30 } })).toMatch(/<input[^>]*name="paymentTermDays"[^>]*value="30"/);
    expect(render(true, { firmenZahlungsziel: 14 })).toContain("Leer gilt das Ziel aus den Einstellungen, 14 Tage.");
    expect(render(true)).toContain("Leer gilt das Ziel aus den Einstellungen.");
  });

  const hinweis = (mehr: Parameters<typeof render>[1]) => /Die Skontofrist[^<]*/.exec(render(false, mehr))?.[0];
  const stufe = (days: string, percent = "2") => ({ percent, days });

  it("weist auch zugeklappt auf eine Stufe hin, die länger ist als das Ziel aus den Einstellungen", () => {
    expect(hinweis({ firmenZahlungsziel: 14, skonto: [stufe("20")] })).toBe(
      "Die Skontofrist von 20 Tagen ist länger als das Zahlungsziel aus den Einstellungen (14 Tage) und entfällt auf neuen Rechnungen. Trage bei diesem Kunden ein Zahlungsziel von mindestens 20 Tagen ein, damit sie gilt.",
    );
    expect(hinweis({ firmenZahlungsziel: 14, skonto: [stufe("10", "3"), stufe("20"), stufe("30", "1")] })).toBe(
      "Die Skontofristen von 20 und 30 Tagen sind länger als das Zahlungsziel aus den Einstellungen (14 Tage) und entfallen auf neuen Rechnungen. Trage bei diesem Kunden ein Zahlungsziel von mindestens 30 Tagen ein, damit sie gelten.",
    );
    // In den Einstellungen „sofort fällig“
    expect(hinweis({ firmenZahlungsziel: 0, skonto: [stufe("1")] })).toBe(
      "Die Skontofrist von 1 Tag ist länger als das Zahlungsziel aus den Einstellungen (0 Tage) und entfällt auf neuen Rechnungen. Trage bei diesem Kunden ein Zahlungsziel von mindestens 1 Tag ein, damit sie gilt.",
    );
  });

  it("ohne Hinweis, wenn alle Stufen passen, der Kunde ein eigenes Ziel oder kein eigenes Skonto hat", () => {
    expect(hinweis({ firmenZahlungsziel: 14, skonto: [stufe("14")] })).toBeUndefined();
    expect(hinweis({ firmenZahlungsziel: 14, skonto: [stufe("20")], initial: { ...initial, paymentTermDays: 30 } })).toBeUndefined();
    expect(hinweis({ firmenZahlungsziel: 14 })).toBeUndefined();
    // Solange das Ziel der Firma nicht geladen ist
    expect(hinweis({ skonto: [stufe("20")] })).toBeUndefined();
  });

  it("das Formular schickt ganze Tage, leer als „wie in den Einstellungen“, und lehnt anderes am Feld ab", () => {
    const eingaben = (paymentTermDays: string) => {
      const form = new FormData();
      form.set("isCustomer", "on");
      form.set("paymentTermDays", paymentTermDays);
      return kontaktEingaben(form, false, [], []);
    };
    expect(eingaben("30")).toMatchObject({ paymentTermDays: 30 });
    expect(eingaben("0")).toMatchObject({ paymentTermDays: 0 });
    expect(eingaben(" ")).toMatchObject({ paymentTermDays: null });
    for (const falsch of ["121", "-1", "14,5", "14.5", "bald"]) {
      const fehler = eingaben(falsch);
      expect(fehler, falsch).toBeInstanceOf(Error);
      expect(weitereAngabenFeld(fehler), falsch).toBe("paymentTermDays");
      expect((fehler as Error).message).toBe("Zahlungsziel muss eine ganze Zahl von 0 bis 120 sein.");
    }
  });
});

describe("Vermerk zur E-Rechnung am Lieferanten (#4058)", () => {
  const lieferant = { ...initial, isCustomer: false, isSupplier: true } as ContactInput;

  it("steht nur bei Lieferanten, mit dem gespeicherten Wert, und in der Überschrift", () => {
    expect(render(true)).not.toContain('name="eInvoiceExemption"');
    expect(render(true, { initial: { ...initial, eInvoiceExemption: "kleinunternehmer" } })).not.toContain("Lieferant ist Kleinunternehmer");
    expect(render(true, { initial: lieferant })).toContain('name="eInvoiceExemption"');
    const html = render(true, { initial: { ...lieferant, eInvoiceExemption: "uebergang_2027" } });
    expect(html).toMatch(/<option value="uebergang_2027" selected="">darf 2027 noch Papier oder einfaches PDF schicken/);
    expect(html).toContain("2027 noch ohne E-Rechnung");
    // Der Hinweis am Beleg schickt hierher: Der zugeklappte Bereich nennt das Feld
    expect(kontaktWeitereKurz({ ...leer, eRechnung: "" })).toMatch(/Rechnungsformat, E-Rechnung$/);
    expect(kontaktWeitereKurz(leer)).toMatch(/Rechnungsformat$/);
  });

  it("das Formular schickt den Wert, leer als „nichts vermerkt“, und ohne das Feld nichts", () => {
    const eingaben = (vermerk?: string) => {
      const form = new FormData();
      form.set("isSupplier", "on");
      if (vermerk !== undefined) form.set("eInvoiceExemption", vermerk);
      return kontaktEingaben(form, false, [], []);
    };
    expect(eingaben("kleinunternehmer")).toMatchObject({ eInvoiceExemption: "kleinunternehmer" });
    expect(eingaben("")).toMatchObject({ eInvoiceExemption: null });
    expect(eingaben()).not.toHaveProperty("eInvoiceExemption");
  });
});

describe("Schalter für vorbereitete Zahlungserinnerungen (#4064)", () => {
  it("steht nur bei Kunden, ab Werk aus, und eingeschaltet in der Überschrift", () => {
    expect(render(true)).toContain('<input type="hidden" name="paymentReminders" value="nein"/>');
    const html = render(true, { initial: { ...initial, paymentReminders: true } });
    expect(html).toContain('<input type="hidden" name="paymentReminders" value="ja"/>');
    expect(html).toMatch(/<summary>.*Zahlungserinnerungen vorbereiten.*<\/summary>/);
    expect(render(true, { initial: { ...initial, isCustomer: false, isSupplier: true, paymentReminders: true } })).not.toContain("Zahlungserinnerungen");
    // Der zugeklappte Bereich nennt das Feld
    expect(kontaktWeitereKurz({ ...leer, erinnerungen: false })).toMatch(/Rechnungsformat, Zahlungserinnerungen$/);
  });

  it("das Formular schickt ein und aus, und ohne das Feld nichts", () => {
    const eingaben = (wert?: string) => {
      const form = new FormData();
      form.set("isCustomer", "on");
      if (wert !== undefined) form.set("paymentReminders", wert);
      return kontaktEingaben(form, false, [], []);
    };
    expect(eingaben("ja")).toMatchObject({ paymentReminders: true });
    expect(eingaben("nein")).toMatchObject({ paymentReminders: false });
    expect(eingaben()).not.toHaveProperty("paymentReminders");
  });
});
