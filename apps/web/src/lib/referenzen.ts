/**
 * Referenzen auf Belegebene aus EN 16931 (#389, #688) für Rechnung, Angebot, Auftragsbestätigung und Vorlage: je Art höchstens eine Nummer, alle
 * zugleich möglich. Eine Liste für Formular, Prüfung am Server und Spalten; die Reihenfolge ist die im Kopf des PDFs
 * (REFERENCE_KEYS in packages/dokumente/src/format.ts).
 */
export const REFERENZ_ARTEN = [
  {
    feld: "buyerOrderReference",
    bt: "BT-13",
    titel: "Bestellung (vom Käufer)",
    kurz: "Bestellnr.",
    hinweis: "Bestellnummer des Kunden, beim Rahmenvertrag die des Abrufs.",
  },
  { feld: "contractReference", bt: "BT-12", titel: "Vertrag", kurz: "Vertrag", hinweis: "Nummer des Vertrags oder Rahmenvertrags mit dem Kunden." },
  { feld: "projectReference", bt: "BT-11", titel: "Projekt", kurz: "Projekt", hinweis: "Projektnummer oder Kommission, die der Kunde auf dem Beleg verlangt." },
  { feld: "sellerOrderReference", bt: "BT-14", titel: "Auftrag (vom Verkäufer)", kurz: "Auftragsnr.", hinweis: "Deine eigene Auftragsnummer." },
  { feld: "despatchAdviceReference", bt: "BT-16", titel: "Lieferschein", kurz: "Lieferschein", hinweis: "Nummer deines Lieferscheins." },
  {
    feld: "receivingAdviceReference",
    bt: "BT-15",
    titel: "Wareneingang",
    kurz: "Wareneingang",
    hinweis: "Nummer, unter der der Kunde den Eingang der Ware gemeldet hat.",
  },
  {
    feld: "tenderReference",
    bt: "BT-17",
    titel: "Ausschreibung / Los",
    kurz: "Ausschreibung",
    hinweis: "Vergabenummer der Ausschreibung oder Nummer des Loses.",
  },
  {
    feld: "invoicedObjectIdentifier",
    bt: "BT-18",
    titel: "Abrechnungsobjekt",
    kurz: "Abrechnungsobjekt",
    hinweis: "Worüber du abrechnest, etwa ein Zähler, ein Anschluss oder ein Fahrzeug.",
  },
  {
    feld: "buyerAccountingReference",
    bt: "BT-19",
    titel: "Buchungsreferenz des Käufers",
    kurz: "Buchungsreferenz",
    hinweis: "Wohin der Kunde bucht, etwa seine Kostenstelle.",
  },
] as const;

export type ReferenzFeld = (typeof REFERENZ_ARTEN)[number]["feld"];

/** Eingabe: je Art ein Text, leer = keine; dazu das Kennungsschema des Abrechnungsobjekts (BT-18-1) */
export type ReferenzWerte = Record<ReferenzFeld | "invoicedObjectScheme", string>;

/** Alle Eingabefelder, auch das Kennungsschema */
export const REFERENZ_FELDER = [...REFERENZ_ARTEN.map((art) => art.feld), "invoicedObjectScheme"] as const satisfies readonly (keyof ReferenzWerte)[];

/** Längste Nummer je Referenz; EN 16931 nennt keine Grenze */
export const REFERENZ_MAX = 100;

/** Ein Objekt mit allen Eingabefeldern, jedes aus seinem Namen berechnet: So fehlt nirgends eins */
export const jeReferenz = <T>(wert: (feld: keyof ReferenzWerte) => T) =>
  Object.fromEntries(REFERENZ_FELDER.map((feld) => [feld, wert(feld)])) as Record<keyof ReferenzWerte, T>;

/** Formularwerte aus Spalten oder Eingaben; was fehlt oder null ist, ist leer */
export function referenzWerte(quelle: Partial<Record<keyof ReferenzWerte, string | null | undefined>>): ReferenzWerte {
  return jeReferenz((feld) => quelle[feld] ?? "");
}

/**
 * Häufige Kennungsschemata für das Abrechnungsobjekt mit deutschem Namen, Codes aus UNTDID 1153. Der Server nimmt jeden Code
 * der Liste an (REST-API, übernommene Rechnungen); ein anderer steht im Formular mit seinem Code.
 */
export const OBJEKT_SCHEMATA = [
  { code: "AVE", titel: "Zählpunkt" },
  { code: "MG", titel: "Zählernummer" },
  { code: "AWN", titel: "Anschlussstelle" },
  { code: "AWV", titel: "Telefonnummer" },
  { code: "ABZ", titel: "Kfz-Kennzeichen" },
  { code: "AKG", titel: "Fahrgestellnummer" },
  { code: "EQ", titel: "Gerätenummer" },
  { code: "SE", titel: "Seriennummer" },
  { code: "ATS", titel: "Objektnummer" },
  { code: "ADE", titel: "Kontonummer" },
  { code: "ZZZ", titel: "Eigene Kennung nach Absprache" },
] as const;

/** Vorgaben am Kontakt für neue Belege und Vorlagen: Bestellung (BT-13) und Vertrag (BT-12) */
export type KontaktReferenzen = Pick<ReferenzWerte, "buyerOrderReference" | "contractReference">;

/** Ein Kontakt oder Beleg mit den beiden Feldern; fehlt eins oder ist es null, ist es leer */
export type KontaktReferenzQuelle = Partial<Record<keyof KontaktReferenzen, string | null>>;

export function kontaktReferenzen(contact: KontaktReferenzQuelle | null | undefined): KontaktReferenzen {
  return { buyerOrderReference: contact?.buyerOrderReference ?? "", contractReference: contact?.contractReference ?? "" };
}

/**
 * Bestellung und Vertrag nach einem Kundenwechsel: Ein leeres Feld und eines mit der Vorgabe des bisherigen Kunden bekommen die
 * des neuen, eine eigene Eingabe bleibt.
 */
export function referenzenNachKundenwechsel(
  werte: KontaktReferenzQuelle,
  bisher: KontaktReferenzQuelle | null | undefined,
  neu: KontaktReferenzQuelle | null | undefined,
): KontaktReferenzen {
  const stand = kontaktReferenzen(werte);
  const vorher = kontaktReferenzen(bisher);
  const vorgabe = kontaktReferenzen(neu);
  const folgt = (feld: keyof KontaktReferenzen) => (stand[feld].trim() === "" || stand[feld] === vorher[feld] ? vorgabe[feld] : stand[feld]);
  return { buyerOrderReference: folgt("buyerOrderReference"), contractReference: folgt("contractReference") };
}
