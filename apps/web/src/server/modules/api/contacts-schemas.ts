import { E_INVOICE_EXEMPTIONS, KUNDENART_KEYS, TAX_TREATMENT_KEYS, inCents, section4ProvisionSchema } from "@haben/core";
import { z } from "zod";
import { land } from "../../../lib/land.ts";
import { contactReferenceSchema, contactSchema as contactInputSchema } from "../stammdaten/index.ts";
import { page, pageQuery, requestSchemas, responseSchemas, timestamp } from "./schemas.ts";

/* Schemas der REST-API für Kontakte: Anlegen, Ändern, Liste und Detail. Gemeinsame Bausteine kommen aus schemas.ts. */

// Die Gebietsangabe setzt eine ausdrückliche Bestätigung in Haben voraus.
const contactApiInputSchema = contactInputSchema.omit({ vatTerritory: true });
const contactFields = contactApiInputSchema.shape;

const contactReferenceFields = {
  externalSource: contactReferenceSchema.shape.externalSource.describe(
    "Quelle des Kontakts in einem anderen System, z. B. abo oder shop; nur zusammen mit externalId. fremdsystem ist reserviert",
  ),
  externalId: contactReferenceSchema.shape.externalId.describe("Kennung des Kontakts in der Quelle; mit externalSource je Firma eindeutig"),
};

/** Beide Felder oder keines; beim Ändern beide null zum Entfernen */
const referencePair = {
  check: ({ externalSource, externalId }: { externalSource?: string | null; externalId?: string | null }) =>
    (externalSource === undefined) === (externalId === undefined) && (externalSource === null) === (externalId === null),
  message: { message: "externalSource und externalId nur zusammen angeben", path: ["externalId"] },
};

/** Neuer Kontakt: nur der Name ist Pflicht, der Rest hat die Vorgaben der Oberfläche */
export const contactCreateSchema = z
  .object({
    ...contactApiInputSchema.partial().shape,
    name: contactFields.name,
    kundennummer: contactFields.kundennummer.optional().describe("Leer: Haben vergibt die nächste Kundennummer, wenn ein Format eingestellt ist"),
    land: contactFields.land.optional().describe(`Ländercode nach ISO 3166-1, Vorgabe ${land.inland}`),
    email: contactFields.email.optional().describe("Eine oder mehrere Adressen, durch Komma getrennt"),
    externalSource: contactReferenceFields.externalSource.optional(),
    externalId: contactReferenceFields.externalId.optional(),
  })
  .strict()
  .refine(referencePair.check, referencePair.message)
  .register(requestSchemas, { id: "ContactCreate" });

/** Änderung: nur die genannten Felder, der Rest bleibt; die Referenz ersetzt oder, mit beiden null, entfernt */
export const contactPatchSchema = z
  .object({
    ...contactApiInputSchema.partial().shape,
    externalSource: contactReferenceFields.externalSource.nullable().optional(),
    externalId: contactReferenceFields.externalId.nullable().optional(),
  })
  .strict()
  .refine(referencePair.check, referencePair.message)
  .register(requestSchemas, { id: "ContactPatch" });

export const CONTACT_DEFAULTS = {
  kundennummer: "",
  adresszusatz: "",
  strasse: "",
  plz: "",
  ort: "",
  land: land.inland,
  email: "",
  telefon: "",
  ustId: "",
  iban: "",
  leitwegId: "",
  defaultFormat: null,
  language: "de",
} as const;

export const contactSchema = z
  .object({
    id: z.uuid(),
    kundennummer: z.string().nullable(),
    name: z.string(),
    adresszusatz: z.string().describe("Abteilung, c/o, Gebäude; in der E-Rechnung BT-51, leer: keiner"),
    strasse: z.string(),
    plz: z.string(),
    ort: z.string(),
    land: z.string(),
    email: z.string(),
    telefon: z.string(),
    kommunikation: z
      .array(z.object({ art: z.enum(["email", "telefon", "webseite"]), zweck: z.string(), wert: z.string() }))
      .describe("Alle Kontaktwege mit Zweck (#912); email und telefon sind daraus abgeleitet"),
    ustId: z.string(),
    iban: z.string().describe("Bevorzugte IBAN, an sie überweist Haben; leer: keine"),
    bankverbindungen: z
      .array(
        z.object({
          iban: z.string(),
          bic: z.string(),
          kontoinhaber: z.string(),
          bezeichnung: z.string(),
          bevorzugt: z.boolean().describe("Genau eine der aktiven; ihre IBAN steht auch in iban"),
          aktiv: z.boolean().describe("false: deaktiviert, zählt nicht mehr als bekannt"),
        }),
      )
      .describe("Alle Bankverbindungen (#915); ändern mit bankverbindungen im PATCH, die Liste ersetzt die bisherige"),
    leitwegId: z.string(),
    unsereLieferantennummer: z.string().describe("Unsere Lieferantennummer bei diesem Kunden, auf der Rechnung und im XML als BT-29; leer: keine"),
    anrede: z.string().describe("Anrede für {anrede} in den Texten von Rechnungen und Angeboten ohne gewählten Ansprechpartner; leer: „Guten Tag“"),
    buyerOrderReference: z.string().describe("Bestellnummer des Kunden (BT-13) als Vorgabe für neue Rechnungen, Angebote und Vorlagen; leer: keine"),
    contractReference: z.string().describe("Vertragsnummer (BT-12) als Vorgabe für neue Rechnungen, Angebote und Vorlagen; leer: keine"),
    hourlyRateCents: inCents(z.number().int()).nullable().describe("Stundensatz für Leistungseinträge in Cent; null: keiner hinterlegt"),
    isCustomer: z
      .boolean()
      .describe("Rolle Kunde: der Kontakt lässt sich bei Rechnungen, Angeboten und Serienrechnungen wählen; mindestens eine der beiden Rollen ist gesetzt"),
    isSupplier: z.boolean().describe("Rolle Lieferant: der Kontakt lässt sich bei Belegen und Dauerbelegen wählen; ein Kontakt kann beide Rollen haben"),
    isSammelkontakt: z.boolean().describe("Sammelkontakt für Fremdrechnungen an Privatkunden ohne USt-IdNr. (#3442); nur Kunden"),
    kundenart: z.enum(KUNDENART_KEYS).describe("Privatperson oder Rechtsform (#781); ungeklaert: noch nicht eingeordnet"),
    defaultFormat: z.enum(["zugferd", "xrechnung-cii", "xrechnung-ubl"]).nullable(),
    language: z.enum(["de", "en"]),
    paymentTermDays: z
      .number()
      .int()
      .nullable()
      .describe("Zahlungsziel in Tagen für neue Rechnungen und Vorlagen an diesen Kunden (#2585); null: wie in den Firmendaten"),
    taxTreatment: z
      .enum(TAX_TREATMENT_KEYS)
      .nullable()
      .describe("Umsatzsteuer-Behandlung für neue Rechnungen, Angebote und Vorlagen an diesen Kunden (#2512); null: wie in den Firmendaten"),
    taxExemption: section4ProvisionSchema.nullable().describe('Vorschrift nach § 4 UStG zu taxTreatment steuerfrei, z. B. {number: "21"}; sonst null'),
    eInvoiceExemption: z
      .enum(E_INVOICE_EXEMPTIONS)
      .nullable()
      .describe(
        "Warum dieser Lieferant Rechnungen ohne E-Rechnung schicken darf (#4058): uebergang_2027 (nur 2027) oder kleinunternehmer; null: nichts vermerkt",
      ),
    paymentReminders: z
      .boolean()
      .describe("Haben bereitet Zahlungserinnerungen zu überfälligen Rechnungen dieses Kunden vor (#4064); gesendet wird erst nach der Freigabe in Haben"),
    lieferanschriften: z
      .array(
        z.object({
          name: z.string(),
          adresszusatz: z.string(),
          strasse: z.string(),
          plz: z.string(),
          ort: z.string(),
          land: z.string(),
          vorgabe: z.boolean().describe("Vorgabe für neue Rechnungen und Angebote im Editor; höchstens eine"),
        }),
      )
      .describe("Gespeicherte Lieferanschriften (#913); der Beleg speichert eine Kopie in deliveryAddress"),
    tags: z.array(z.string()).describe("Namen der Tags, alphabetisch (#2377); ändern mit tags im PATCH, die Liste ersetzt die bisherige"),
    externalSource: z.string().nullable().describe("Quelle des Kontakts in einem anderen System (#3500); null: keine Referenz"),
    externalId: z.string().nullable().describe("Kennung des Kontakts in der Quelle"),
    version: z.number().int().describe("Steigt mit jeder Änderung; alte Stände bleiben in Haben erhalten"),
    archived: z.boolean(),
    url: z.url().describe("Seite des Kontakts in Haben"),
    createdAt: timestamp,
    updatedAt: timestamp,
  })
  .register(responseSchemas, { id: "Contact" });

export const contactListSchema = page(contactSchema).register(responseSchemas, { id: "ContactList" });

export const contactQuerySchema = z
  .object({
    q: z.string().trim().max(200).optional().describe("Sucht in Name, E-Mail und Kundennummer, ohne Groß- und Kleinschreibung"),
    archived: z.enum(["true", "false"]).default("false").describe("true: auch archivierte Kontakte"),
    role: z
      .enum(["kunde", "lieferant"])
      .optional()
      .describe("Nur Kunden (kunde) oder nur Lieferanten (lieferant); wer beides ist, steht in beiden. Fehlt = alle"),
    externalSource: z.string().trim().min(1).max(40).optional().describe("Nur Kontakte aus dieser Quelle"),
    externalId: z.string().trim().min(1).max(100).optional().describe("Mit externalSource: der Kontakt zu dieser Kennung"),
    ...pageQuery,
  })
  .strict();
