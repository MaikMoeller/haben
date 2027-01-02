import { ABRECHNUNGSOBJEKT_SCHEMATA, type OrderReferences } from "@haben/dokumente";
import { z } from "zod";
import {
  jeReferenz,
  type KontaktReferenzQuelle,
  kontaktReferenzen,
  referenzenNachKundenwechsel,
  REFERENZ_FELDER,
  REFERENZ_MAX,
  type ReferenzWerte,
  referenzWerte,
} from "../../../lib/referenzen.ts";

/**
 * Referenzen BT-11 bis BT-19 an Rechnung, Angebot, Auftragsbestätigung und Vorlage (#389, #688). EN 16931 kennt für die Kennungen keine Höchstlänge;
 * 100 Zeichen reichen für jede Bestellnummer. Was davon im Formular steht, sagt lib/referenzen.ts.
 */
const reference = z.string().trim().max(REFERENZ_MAX, "Höchstens 100 Zeichen").default("");

export const referenceFieldsSchema = {
  /** Bestellnummer des Kunden (BT-13) */
  buyerOrderReference: reference,
  /** Eigene Auftragsnummer (BT-14) */
  sellerOrderReference: reference,
  /** Lieferscheinnummer (BT-16) */
  despatchAdviceReference: reference,
  /** Projektnummer (BT-11) */
  projectReference: reference,
  /** Vertragsnummer (BT-12) */
  contractReference: reference,
  /** Wareneingang beim Kunden (BT-15) */
  receivingAdviceReference: reference,
  /** Ausschreibung oder Los (BT-17) */
  tenderReference: reference,
  /** Abrechnungsobjekt (BT-18) */
  invoicedObjectIdentifier: reference,
  /** Kennungsschema des Abrechnungsobjekts (BT-18-1), Code aus UNTDID 1153 */
  invoicedObjectScheme: z
    .string()
    .trim()
    .refine((code) => code === "" || ABRECHNUNGSOBJEKT_SCHEMATA.has(code), "Kein Code der Liste UNTDID 1153")
    .default(""),
  /** Buchungsreferenz des Kunden (BT-19) */
  buyerAccountingReference: reference,
} satisfies Record<keyof ReferenzWerte, z.ZodType>;

/** Referenzen zu einem Beleg, der eigene mitbringt: je Feld optional, fehlt es, gilt die des Belegs */
export const referenceOverridesSchema = jeReferenz((feld) => referenceFieldsSchema[feld].removeDefault().optional());

/** Spalten an Rechnung und Angebot: Die drei aus #389 sind leer, die späteren null, wenn es keine gibt (0685) */
const LEERE_SPALTEN = ["buyerOrderReference", "sellerOrderReference", "despatchAdviceReference"] as const satisfies readonly (keyof ReferenzWerte)[];
type LeereSpalte = (typeof LEERE_SPALTEN)[number];
export type ReferenceColumns = Record<LeereSpalte, string> & Record<Exclude<keyof ReferenzWerte, LeereSpalte>, string | null>;

type ReferenceInput = Partial<Record<keyof ReferenzWerte, string | null | undefined>>;

/** Referenzen zum Speichern: ohne Leerzeichen am Rand, ein Kennungsschema nur mit Abrechnungsobjekt */
export function savedReferences(input: ReferenceInput): ReferenzWerte {
  const werte = referenzWerte(input);
  const sauber = jeReferenz((feld) => werte[feld].trim());
  return { ...sauber, invoicedObjectScheme: sauber.invoicedObjectIdentifier && sauber.invoicedObjectScheme };
}

/** Spalten an Rechnung und Angebot aus der Eingabe oder einem anderen Beleg; fehlt ein Feld, gibt es die Referenz nicht */
export function referenceColumns(input: ReferenceInput): ReferenceColumns {
  const werte = savedReferences(input);
  const ohne = (feld: keyof ReferenzWerte) => ((LEERE_SPALTEN as readonly string[]).includes(feld) ? "" : null);
  return jeReferenz((feld) => werte[feld] || ohne(feld)) as ReferenceColumns;
}

/** Name der Referenz im Dokument (OrderReferences) je Spalte */
const IM_DOKUMENT = {
  buyerOrderReference: "buyerOrder",
  sellerOrderReference: "sellerOrder",
  despatchAdviceReference: "despatchAdvice",
  projectReference: "project",
  contractReference: "contract",
  receivingAdviceReference: "receivingAdvice",
  tenderReference: "tender",
  invoicedObjectIdentifier: "invoicedObject",
  invoicedObjectScheme: "invoicedObjectScheme",
  buyerAccountingReference: "buyerAccounting",
} as const satisfies Record<keyof ReferenzWerte, keyof OrderReferences>;

/** Die Referenzen für PDF und XML; ohne gesetzte Referenz nichts */
export function documentReferences(row: ReferenceInput): { references?: OrderReferences } {
  const gesetzt = REFERENZ_FELDER.flatMap((spalte) => (row[spalte] ? [[IM_DOKUMENT[spalte], row[spalte]] as const] : []));
  return gesetzt.length > 0 ? { references: Object.fromEntries(gesetzt) } : {};
}

/** Umkehrung von documentReferences: die Referenzen eines gespeicherten Dokuments als Eingabe */
export function referencesOfDocument(references: OrderReferences | undefined): ReferenzWerte {
  return jeReferenz((spalte) => references?.[IM_DOKUMENT[spalte]] ?? "");
}

/**
 * Referenzen einer Rechnung aus der Auftragsbestätigung: alle wie auf ihr, als Auftragsnummer (BT-14) die eigene, sonst ihre
 * Nummer. Welcher Lieferschein zur Rechnung gehört, sagt sie nicht. Ohne Angebot kennt sie Bestellung und Vertrag nur aus der
 * Eingabe; was dort fehlt, kommt vom Kunden (#688).
 */
export function referencesFromConfirmation(
  confirmation: { number: string; quoteId: string | null; document: { references?: OrderReferences } },
  contact: KontaktReferenzQuelle | undefined,
): ReferenzWerte {
  const references = referencesOfDocument(confirmation.document.references);
  return {
    ...references,
    ...(confirmation.quoteId ? {} : referenzenNachKundenwechsel(references, null, contact)),
    sellerOrderReference: references.sellerOrderReference || confirmation.number,
    despatchAdviceReference: "",
  };
}

type ReferenceConfirmation = Parameters<typeof referencesFromConfirmation>[0];

/**
 * Referenzen einer Rechnung aus Lieferscheinen (#3546, #688). EN 16931 kennt jede je Rechnung höchstens einmal: Sie steht nur da,
 * wenn sie für alle Lieferscheine gilt, das Abrechnungsobjekt (BT-18) nur mit gleichem Kennungsschema. Einer ohne Bestätigung
 * bekommt Bestellung und Vertrag vom Kunden.
 */
export function referencesFromDeliveryNotes(
  notes: { number: string; confirmation: ReferenceConfirmation | undefined }[],
  contact: KontaktReferenzQuelle | undefined,
): ReferenzWerte {
  const each = notes.map(({ confirmation }) => (confirmation ? referencesFromConfirmation(confirmation, contact) : referenzWerte(kontaktReferenzen(contact))));
  const [first] = each;
  const same = (feld: keyof ReferenzWerte) => each.every((references) => references[feld] === first?.[feld]);
  const common = jeReferenz((feld) => (first && same(feld) && (feld !== "invoicedObjectIdentifier" || same("invoicedObjectScheme")) ? first[feld] : ""));
  return { ...common, despatchAdviceReference: notes.length === 1 ? notes[0]!.number : "" };
}

/**
 * Referenzen einer Rechnung aus dem Angebot: alle wie im Angebot, als Auftragsnummer die eigene des Angebots, sonst seine
 * Nummer (#389)
 */
export function referencesFromQuote(quote: ReferenceInput & { number: string | null }): ReferenzWerte {
  return { ...referenzWerte(quote), sellerOrderReference: quote.sellerOrderReference || (quote.number ?? "") };
}
