import {
  inCents,
  joinEmails,
  MAX_EMAIL_RECIPIENTS,
  normalizeTelefon,
  personenkontoProblem,
  E_INVOICE_EXEMPTIONS,
  KUNDENART_KEYS,
  KEINE_KONTAKT_VORGABE,
  KEINE_KONTAKT_VORGABE_GRUND,
  keineKontaktVorgabe,
  section4ProvisionSchema,
  skontoProblem,
  skontoStufenSchema,
  splitEmails,
  TAX_TREATMENT_KEYS,
  telefonProblem,
  VAT_TERRITORIES,
  type PersonenkontoRolle,
  type VatTerritory,
} from "@haben/core";
import { z } from "zod";
import { REFERENZ_MAX } from "../../../lib/referenzen.ts";
import { kommunikationSchema } from "./kommunikation.ts";
import { kontaktBankverbindungenSchema } from "./kontakt-bankverbindungen.ts";
import { lieferanschriftenSchema } from "./lieferanschriften.ts";

function personenkonto(rolle: PersonenkontoRolle) {
  return z.optional(
    z.nullable(z.number()).superRefine((nr, ctx) => {
      const problem = nr === null ? null : personenkontoProblem(rolle, nr);
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    }),
  );
}

export const contactSchema = z.object({
  kundennummer: z.string().trim().max(40),
  name: z.string().trim().min(1, "Name fehlt").max(200),
  /** Abteilung, c/o, Gebäude oder Stockwerk (#914); fehlt = leer */
  adresszusatz: z.string().trim().max(100).default(""),
  strasse: z.string().trim().max(200),
  plz: z.string().trim().max(10),
  ort: z.string().trim().max(100),
  land: z
    .string()
    .trim()
    .regex(/^[A-Z]{2}$/, "Ländercode wie DE"),
  vatTerritory: z
    .enum(Object.keys(VAT_TERRITORIES) as VatTerritory[])
    .nullable()
    .optional(),
  /**
   * Eine oder mehrere Adressen als Text, durch Komma getrennt (API, Import); gespeichert mit „, “. Das Formular schickt
   * kommunikation, dann gilt die Liste (unten).
   */
  email: z
    .string()
    .trim()
    .max(1000)
    .default("")
    .refine((value) => splitEmails(value).length <= MAX_EMAIL_RECIPIENTS, `Höchstens ${MAX_EMAIL_RECIPIENTS} E-Mail-Adressen`)
    .refine((value) => splitEmails(value).every((v) => z.email().safeParse(v).success), "Keine gültige E-Mail-Adresse")
    .transform((value) => joinEmails(splitEmails(value))),
  /** Fehlt = leer, wie bei Kontakten von vor #322; wie email, solange keine Liste kommt */
  telefon: z
    .string()
    .default("")
    .superRefine((value, ctx) => {
      const problem = telefonProblem(value);
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    })
    .transform(normalizeTelefon),
  ustId: z.union([
    z.literal(""),
    z
      .string()
      .trim()
      .regex(/^[A-Z]{2}[0-9A-Z+*.]{2,12}$/, "USt-IdNr. hat die Form DE123456789"),
  ]),
  /** Bevorzugte Bankverbindung; fehlt = unverändert, neu = keine */
  iban: z
    .optional(
      z.union([
        z.literal(""),
        z
          .string()
          .trim()
          .regex(/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/, "IBAN ohne Leerzeichen"),
      ]),
    )
    .describe(
      "Bevorzugte IBAN: An sie überweist Haben. Eine noch nicht hinterlegte ersetzt die bevorzugte Bankverbindung, eine hinterlegte aktive wird die bevorzugte; fehlt: unverändert. Neben bankverbindungen muss sie deren bevorzugte nennen",
    ),
  /** Alle Bankverbindungen (#915); fehlt = unverändert */
  bankverbindungen: z
    .optional(kontaktBankverbindungenSchema)
    .describe("Alle Bankverbindungen des Kontakts, genau eine aktive mit bevorzugt: true; ersetzt die bisherige Liste, fehlt: unverändert"),
  leitwegId: z.string().trim().max(46, "Leitweg-ID: höchstens 46 Zeichen"),
  /** Unsere Lieferantennummer beim Kunden (#711), im XML Verkäuferkennung BT-29; fehlt = leer */
  unsereLieferantennummer: z.string().trim().max(40, "Unsere Lieferantennummer: höchstens 40 Zeichen").default(""),
  /** Anrede für {anrede} ohne gewählten Ansprechpartner (#3847), Länge wie dort (contact-persons.ts) */
  anrede: z
    .optional(z.string().trim().max(100, "Anrede: höchstens 100 Zeichen"))
    .describe("Anrede für {anrede} in den Texten von Rechnungen und Angeboten ohne gewählten Ansprechpartner; leer: „Guten Tag“, fehlt: unverändert"),
  /** Bestellung (BT-13) und Vertrag (BT-12) als Vorgabe für neue Belege (#688), Länge wie dort (order-references.ts) */
  buyerOrderReference: z
    .optional(z.string().trim().max(REFERENZ_MAX, `Bestellnummer: höchstens ${REFERENZ_MAX} Zeichen`))
    .describe(
      "Bestellnummer des Kunden (BT-13) als Vorgabe für neue Rechnungen, Angebote und Vorlagen, etwa bei einer Rahmenbestellung; leer: keine, fehlt: unverändert",
    ),
  contractReference: z
    .optional(z.string().trim().max(REFERENZ_MAX, `Vertragsnummer: höchstens ${REFERENZ_MAX} Zeichen`))
    .describe("Vertragsnummer (BT-12) als Vorgabe für neue Rechnungen, Angebote und Vorlagen; leer: keine, fehlt: unverändert"),
  defaultFormat: z.enum(["zugferd", "xrechnung-cii", "xrechnung-ubl"]).nullable(),
  /** Zahlungsziel neuer Rechnungen und Vorlagen (#2585) */
  paymentTermDays: z
    .optional(z.nullable(z.number().int("Zahlungsziel in ganzen Tagen").min(0, "Zahlungsziel: mindestens 0 Tage").max(120, "Zahlungsziel: höchstens 120 Tage")))
    .describe("Zahlungsziel in Tagen (0 bis 120) für neue Rechnungen und Vorlagen an diesen Kunden; null: wie in den Firmendaten, fehlt: unverändert"),
  /**
   * Skonto für Rechnungen an diesen Kunden; null = Vorgabe aus den Firmendaten, leer = kein Skonto, fehlt = unverändert.
   * Eine Frist länger als das Zahlungsziel der Rechnung entfällt dort (zahlungsVorgabe).
   */
  skonto: z.optional(z.nullable(skontoStufenSchema)).superRefine((skonto, ctx) => {
    // Gegen ein eigenes Zahlungsziel prüft assertSkontoImZiel (contacts.ts), auch gegen das gespeicherte; hier nur doppelte Fristen und die Reihenfolge der Sätze prüfen
    const problem = skonto ? skontoProblem(skonto, 120) : null;
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  }),
  /** Gespeicherte Lieferanschriften (#913), höchstens eine als Vorgabe; fehlt = unverändert */
  lieferanschriften: z.optional(lieferanschriftenSchema),
  /** Sprache von Rechnungen und Angeboten */
  language: z.enum(["de", "en"]).default("de"),
  /** Rollen; mindestens eine (cleanRoles). Fehlt = Kunde wie bisher */
  isCustomer: z.boolean().default(true),
  isSupplier: z.boolean().default(false),
  lieferantennummer: z.string().trim().max(40).default(""),
  /** Sammelkontakt (#3442), nur für Kunden; fehlt = unverändert */
  isSammelkontakt: z
    .optional(z.boolean())
    .describe(
      "Sammelkontakt nur für Kunden: Rechnungen an Privatkunden ohne USt-IdNr., die ein Fremdsystem mit dieser contactId einliefert, gelten bei „Alle eindeutigen übernehmen“ als eindeutig; fehlt: unverändert",
    ),
  /** Privatperson oder Rechtsform (#781), fehlt = unverändert, beim Anlegen „ungeklaert“ */
  kundenart: z
    .optional(z.enum(KUNDENART_KEYS))
    .describe("Kundenart: Privatperson oder Rechtsform, ungeklaert = noch nicht eingeordnet; Haben leitet sie nie ab, fehlt: unverändert"),
  /** DATEV-Personenkonten (#327); null = keins, fehlt = unverändert */
  debitorNr: personenkonto("debitor"),
  kreditorNr: personenkonto("kreditor"),
  /** Stundensatz in Cent für Leistungseinträge (#417); null = keiner, fehlt = unverändert */
  hourlyRateCents: z.optional(
    z.nullable(inCents(z.number().int("Stundensatz in ganzen Cent").min(0, "Stundensatz nicht negativ").max(100_000_00, "Stundensatz: höchstens 100.000 €"))),
  ),
  /**
   * Umsatzsteuer-Behandlung für neue Rechnungen, Angebote und Vorlagen (#2512); null = wie in den Einstellungen, fehlt =
   * unverändert. Zur Kleinunternehmerregelung muss sie erst beim Entwurf passen (kontaktSteuerVorgabe); was nur einen
   * einzelnen Vorgang betrifft, lehnt sie ab wie die Auswahl am Kontakt (KEINE_KONTAKT_VORGABE).
   */
  // exclude statt refine: So fehlt der Wert auch in der Liste der OpenAPI, und ein Tippfehler bekommt die übliche Meldung
  taxTreatment: z.optional(
    z.nullable(
      z.enum(TAX_TREATMENT_KEYS).exclude(KEINE_KONTAKT_VORGABE, { error: (iss) => (keineKontaktVorgabe(iss.input) ? KEINE_KONTAKT_VORGABE_GRUND : undefined) }),
    ),
  ),
  /** Vorschrift nach § 4 UStG zu „steuerfrei“ (#2512); bei anderen Behandlungen gespeichert als null */
  taxExemption: z.optional(z.nullable(section4ProvisionSchema)),
  /** Vermerk am Lieferanten für den Hinweis zur E-Rechnung am Beleg (#4058) */
  eInvoiceExemption: z
    .optional(z.nullable(z.enum(E_INVOICE_EXEMPTIONS)))
    .describe(
      "Warum dieser Lieferant Rechnungen ohne E-Rechnung schicken darf: uebergang_2027 (Übergangsregel, nur 2027) oder kleinunternehmer; null: nichts vermerkt, fehlt: unverändert",
    ),
  /** Zahlungserinnerungen vorbereiten (#4064); gesendet wird erst nach der Freigabe in Haben; fehlt = unverändert */
  paymentReminders: z
    .optional(z.boolean())
    .describe("Zahlungserinnerungen zu überfälligen Rechnungen dieses Kunden vorbereiten; gesendet wird erst nach der Freigabe in Haben. Fehlt: unverändert"),
  /** Bankverbindung für neue Rechnungen und Angebote (#1887); null = Standard, fehlt = unverändert */
  bankverbindungId: z.optional(z.nullable(z.uuid())),
  /** Markenprofil für neue Rechnungen und Angebote (#245); null = Standardprofil, fehlt = unverändert */
  letterheadProfileId: z.optional(z.nullable(z.uuid())),
  /** Alle Kontaktwege mit Zweck (#912); fehlt = aus email und telefon, sonst gilt die Liste */
  kommunikation: z.optional(kommunikationSchema),
  /** Namen der Tags (#2377); fehlende entstehen, Groß- und Kleinschreibung zählt nicht; fehlt = unverändert */
  tags: z.optional(z.array(z.string().max(200)).max(100, "Höchstens 100 Tags")).describe("Namen der Tags; fehlende werden angelegt, fehlt: unverändert"),
});

export type ContactInput = z.input<typeof contactSchema>;
