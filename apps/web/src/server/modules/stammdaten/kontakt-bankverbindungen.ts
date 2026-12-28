// Bankverbindungen am Kontakt (#915): Liste und Feld `iban` zusammen speichern

import {
  bankverbindungenAusIban,
  bankverbindungenProblem,
  bevorzugteIban,
  compactIban,
  gruppierteIban,
  isValidBic,
  type KontaktBankverbindung,
  kontaktBankverbindungen,
  type KontaktMitBank,
  MAX_KONTAKT_BANKVERBINDUNGEN,
  mitBankverbindung,
} from "@haben/core";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { melden } from "../webhooks/index.ts";
import { assertIban, ContactError } from "./contact-feldpruefung.ts";

/** Eine Bankverbindung; die Prüfziffer prüft erst das Speichern, damit eine alte IBAN andere Angaben nicht aufhält (#914) */
const bankverbindungSchema = z.object({
  iban: z.string().trim().min(1, "IBAN fehlt").max(60).transform(compactIban),
  bic: z
    .string()
    .trim()
    .max(20)
    .default("")
    .transform(compactIban)
    .refine((bic) => bic === "" || isValidBic(bic), "BIC hat 8 oder 11 Zeichen, etwa COBADEFFXXX"),
  kontoinhaber: z.string().trim().max(70, "Kontoinhaber: höchstens 70 Zeichen").default(""),
  bezeichnung: z.string().trim().max(60, "Bezeichnung: höchstens 60 Zeichen").default(""),
  bevorzugt: z.boolean().default(false),
  aktiv: z.boolean().default(true),
});

/** Die ganze Liste: genau eine der aktiven ist bevorzugt, keine IBAN steht doppelt da */
export const kontaktBankverbindungenSchema = z
  .array(bankverbindungSchema)
  .max(50)
  .superRefine((liste, ctx) => {
    const problem = bankverbindungenProblem(liste);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

/** IBANs, an die Haben für Belege dieses Kontakts schon eine SEPA-Überweisung erzeugt hat: nicht mehr löschbar, nur zu deaktivieren */
export async function gesperrteBankverbindungen(contactId: string, q: Db | Tx = db): Promise<string[]> {
  const { documents, sepaTransferItems } = schema;
  const rows = await q
    .selectDistinct({ iban: sepaTransferItems.creditorIban })
    .from(sepaTransferItems)
    .innerJoin(documents, eq(documents.id, sepaTransferItems.documentId))
    .where(eq(documents.supplierContactId, contactId));
  return rows.map((row) => compactIban(row.iban));
}

type Bankfelder = { iban: string; bankverbindungen: KontaktBankverbindung[] };
type Eingabe = { iban?: string | undefined; bankverbindungen?: z.input<typeof kontaktBankverbindungenSchema> | undefined };

/**
 * Liste und `iban` nach dem Speichern eines Kontakts. Ohne beides bleibt alles, wie es ist. `iban` allein (API, Import)
 * meint die bevorzugte (bankverbindungenAusIban); neben einer Liste muss sie deren bevorzugte nennen.
 */
export function bankfelder(eingabe: Eingabe, bisher: KontaktMitBank = {}): Bankfelder {
  const liste = eingabe.bankverbindungen && kontaktBankverbindungenSchema.parse(eingabe.bankverbindungen);
  // Eine leere Liste neben einer IBAN stammt aus einem Stand vor #915, etwa einer Exportdatei
  const neu = liste && (liste.length > 0 || !eingabe.iban) ? liste : listeAusIban(eingabe.iban, [...kontaktBankverbindungen(bisher)]);
  const iban = bevorzugteIban(neu);
  if (eingabe.iban && compactIban(eingabe.iban) !== compactIban(iban)) {
    throw new ContactError("iban und bankverbindungen nennen verschiedene bevorzugte IBANs. Nenne nur eins von beiden.", { felder: ["iban"] });
  }
  return { iban, bankverbindungen: neu };
}

function listeAusIban(iban: string | undefined, bisher: KontaktBankverbindung[]): KontaktBankverbindung[] {
  if (iban === undefined) return bisher;
  const neu = bankverbindungenAusIban(iban, bisher);
  if (neu) return neu;
  const grund = iban
    ? `Die IBAN ${gruppierteIban(iban)} ist im Kontakt deaktiviert. Aktiviere sie dort unter Bankverbindungen, wenn sie wieder gelten soll.`
    : "Der Kontakt hat weitere Bankverbindungen. Lege fest, welche statt der geleerten bevorzugt ist.";
  throw new ContactError(grund, { felder: ["iban"] });
}

/** Prüft, was an der Liste neu ist: Prüfziffer und Zahl; ein alter Stand hält das Speichern anderer Felder nicht auf */
export function assertBankfelder({ bankverbindungen }: Bankfelder, bisher: KontaktMitBank = {}): void {
  const alt = kontaktBankverbindungen(bisher);
  const bekannt = new Set(alt.map((b) => compactIban(b.iban)));
  for (const { iban } of bankverbindungen) if (!bekannt.has(compactIban(iban))) assertIban(iban);
  if (bankverbindungen.length > MAX_KONTAKT_BANKVERBINDUNGEN && bankverbindungen.length > alt.length) {
    throw new ContactError(`Höchstens ${MAX_KONTAKT_BANKVERBINDUNGEN} Bankverbindungen je Kontakt.`, { felder: ["iban"] });
  }
}

/**
 * Wie `bankfelder` für einen gespeicherten Kontakt: Eine Bankverbindung, an die schon eine Überweisung ging, verschwindet
 * nicht. Aus der Liste gestrichen lehnt Haben ab; ersetzt sie nur das Feld `iban`, bleibt sie deaktiviert stehen.
 */
export async function geaenderteBankfelder(tx: Tx, id: string, eingabe: Eingabe, bisher: KontaktMitBank): Promise<Bankfelder> {
  const felder = bankfelder(eingabe, bisher);
  assertBankfelder(felder, bisher);
  // Verglichen ohne Leerzeichen: Ein alter Stand kann die IBAN noch so tragen, wie sie einmal eingegeben wurde
  const geblieben = new Set(felder.bankverbindungen.map((b) => compactIban(b.iban)));
  const entfernt = kontaktBankverbindungen(bisher).filter((b) => !geblieben.has(compactIban(b.iban)));
  if (entfernt.length === 0) return felder;
  const gesperrt = new Set(await gesperrteBankverbindungen(id, tx));
  const bleiben = entfernt.filter((b) => gesperrt.has(compactIban(b.iban)));
  if (bleiben.length > 0 && eingabe.bankverbindungen) {
    throw new ContactError(`An ${gruppierteIban(bleiben[0]!.iban)} ging schon eine Überweisung aus Haben. Du kannst sie nur deaktivieren.`);
  }
  return { ...felder, bankverbindungen: [...bleiben.map((b) => ({ ...b, bevorzugt: false, aktiv: false })), ...felder.bankverbindungen] };
}

/** Sperrt den Kontakt, bildet seine neue Liste und speichert sie; das erhöht wie jede Änderung am Kontakt seine Version */
async function aendern(tx: Tx, id: string, neu: (kontakt: { version: number } & KontaktMitBank) => KontaktBankverbindung[]): Promise<void> {
  const c = schema.contacts;
  const [kontakt] = await tx.select({ version: c.version, iban: c.iban, bankverbindungen: c.bankverbindungen }).from(c).where(eq(c.id, id)).for("update");
  if (!kontakt) throw new ContactError("Kontakt nicht gefunden.");
  const felder = await geaenderteBankfelder(tx, id, { bankverbindungen: neu(kontakt) }, kontakt);
  await tx.update(c).set(felder).where(eq(c.id, id));
  await melden(tx, "kontakt.geaendert", id);
}

/** Kontakt in der Version, die die Person gesehen hat: Hierhin geht Geld, darum nie über eine fremde Änderung hinweg */
export const gesehenerKontaktSchema = z.object({ id: z.uuid(), version: z.number().int() });
export type GesehenerKontakt = z.infer<typeof gesehenerKontaktSchema>;

function assertGesehen(kontakt: { version: number }, version: number): void {
  if (kontakt.version !== version) throw new ContactError("Der Kontakt wurde zwischenzeitlich geändert. Lade die Seite neu.");
}

export const bankverbindungenSpeichernSchema = gesehenerKontaktSchema.extend({
  bankverbindungen: kontaktBankverbindungenSchema,
});

/** Ersetzt die Bankverbindungen des Kontakts durch die ganze Liste, wie die Karte am Kontakt sie schickt */
export async function setKontaktBankverbindungen(actor: string, input: z.input<typeof bankverbindungenSpeichernSchema>): Promise<void> {
  const { id, version, bankverbindungen } = bankverbindungenSpeichernSchema.parse(input);
  await withActor(actor, (tx) =>
    aendern(tx, id, (kontakt) => {
      assertGesehen(kontakt, version);
      return bankverbindungen;
    }),
  );
}

/** Angaben aus dem Dialog „Im Kontakt speichern“: als weitere oder als bevorzugte Bankverbindung */
export const neueBankverbindungSchema = bankverbindungSchema.omit({ aktiv: true });
export type NeueBankverbindungInput = z.input<typeof neueBankverbindungSchema>;

/**
 * Eine Bankverbindung mehr am Kontakt, ausdrücklich bestätigt am Beleg oder an der Zahlung. In der Transaktion des
 * Aufrufers, der vorher prüft, dass die IBAN wirklich von dort kommt. Ein offen gebliebener Dialog schaltet so auch keine IBAN
 * wieder ein, die inzwischen jemand deaktiviert hat.
 */
export async function addKontaktBankverbindung(tx: Tx, { id, version }: GesehenerKontakt, neu: z.output<typeof neueBankverbindungSchema>): Promise<void> {
  await aendern(tx, id, (kontakt) => {
    assertGesehen(kontakt, version);
    return mitBankverbindung(kontaktBankverbindungen(kontakt), { ...neu, aktiv: true });
  });
}
