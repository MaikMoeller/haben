import {
  compactIban,
  ibanAbgleich,
  isValidIban,
  type IbanAbgleich,
  type IbanWahl,
  type KontaktBankverbindung,
  kontaktBankverbindungen,
  rechnungsIbanDeaktiviert,
} from "@haben/core";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { addKontaktBankverbindung, type GesehenerKontakt, neueBankverbindungSchema, type NeueBankverbindungInput } from "../stammdaten/index.ts";
import { BankError } from "./bank-error.ts";
import { type DocumentPayee, documentPayees, ibanDecisions, ibanQuellen } from "./document-payees.ts";

/**
 * Abweichende IBAN der E-Rechnung am Beleg (#410): der Abgleich mit dem Kontakt (ibanAbgleich in @haben/core) und die
 * Entscheidung je Beleg, welche IBAN gilt. Die Entscheidung steht in einer eigenen, nur anhängbaren Tabelle, damit sie
 * auch am gebuchten Beleg möglich ist, ohne dessen Sperre zu lockern; Kontakt und Beleg bleiben unverändert. In den
 * Kontakt kommt eine IBAN nur über „Im Kontakt speichern“ (saveDocumentIban, #915).
 */

const VERALTET = "Die IBANs haben sich geändert. Bitte die Seite neu laden und noch einmal entscheiden.";

/** Abgleich der IBANs für die Belegseite */
export async function documentIbanCheck(documentId: string, q: Db | Tx = db): Promise<IbanAbgleich> {
  const [payees, decisions] = await Promise.all([documentPayees([documentId], q), ibanDecisions([documentId], q)]);
  return ibanAbgleich(ibanQuellen(payees.get(documentId)), decisions.get(documentId) ?? []);
}

/** Kontakt des Lieferanten am Beleg mit allen Bankverbindungen, auch deaktivierten: zum Vergleich mit der E-Rechnung (#915) */
export interface LieferantBank {
  id: string;
  version: number;
  name: string;
  bankverbindungen: readonly KontaktBankverbindung[];
}

/** null: Am Beleg hängt kein Kontakt */
export async function lieferantBank(documentId: string): Promise<LieferantBank | null> {
  const c = schema.contacts;
  const [kontakt] = await db
    .select({ id: c.id, version: c.version, name: c.name, iban: c.iban, bankverbindungen: c.bankverbindungen })
    .from(schema.documents)
    .innerJoin(c, eq(c.id, schema.documents.supplierContactId))
    .where(eq(schema.documents.id, documentId));
  return kontakt ? { id: kontakt.id, version: kontakt.version, name: kontakt.name, bankverbindungen: kontaktBankverbindungen(kontakt) } : null;
}

const ibanFeld = z.string().trim().min(1).max(40);

/** Die IBANs sind die, die die Person gesehen hat; passen sie nicht mehr, entscheidet sie nicht über etwas anderes */
export const ibanDecisionSchema = z.discriminatedUnion("wahl", [
  z.object({
    wahl: z.enum(["kontakt", "e-rechnung"]),
    /** Bevorzugte IBAN des Kontakts; null: Kontakt ohne IBAN, bestätigt wird die IBAN aus der E-Rechnung */
    kontaktIban: ibanFeld.nullable(),
    rechnungsIban: ibanFeld,
  }),
  z.object({
    /** Überweisung an diese Bankverbindung des Kontakts statt an die bevorzugte (#915) */
    wahl: z.literal("bankverbindung"),
    kontaktIban: ibanFeld,
    /** null: Beleg ohne IBAN aus einer E-Rechnung */
    rechnungsIban: ibanFeld.nullable(),
  }),
]);

export type IbanDecisionInput = z.input<typeof ibanDecisionSchema>;

/** Sperrt den Beleg gegen Änderungen am Kontakt des Lieferanten, während sich jemand entscheidet */
async function lockDocument(tx: Tx, documentId: string) {
  const [doc] = await tx
    .select({ lockedAt: schema.documents.lockedAt, contactId: schema.documents.supplierContactId })
    .from(schema.documents)
    .where(eq(schema.documents.id, documentId))
    .for("share");
  if (!doc) throw new BankError("Beleg nicht gefunden.");
  return doc;
}

/** Passt die Entscheidung noch zu dem, was Kontakt und E-Rechnung jetzt nennen? */
function nochAktuell(payee: DocumentPayee | undefined, wahl: IbanWahl, gesehen: { kontaktIban: string | null; rechnungsIban: string | null }) {
  const quellen = ibanQuellen(payee);
  if (wahl === "bankverbindung") {
    return quellen.rechnungsIban === gesehen.rechnungsIban && (payee?.bankverbindungen ?? []).some((b) => compactIban(b.iban) === gesehen.kontaktIban);
  }
  const abgleich = ibanAbgleich(quellen, []);
  if (abgleich.art === "keine" || abgleich.art === "gleich") return false;
  return abgleich.rechnungsIban === gesehen.rechnungsIban && (abgleich.art === "abweichend" ? abgleich.kontaktIban : null) === gesehen.kontaktIban;
}

/**
 * Hält fest, welche IBAN für diesen Beleg gilt, nur für das gesehene Paar: bei einer Abweichung die des Kontakts oder
 * die der E-Rechnung, bei einem Kontakt ohne IBAN die Bestätigung der IBAN aus der E-Rechnung, oder ausdrücklich eine
 * andere Bankverbindung des Kontakts. Den Kontakt ändert Haben dabei nie.
 */
export async function decideDocumentIban(actor: string, documentId: string, input: IbanDecisionInput): Promise<void> {
  const { wahl, ...parsed } = ibanDecisionSchema.parse(input);
  const kontaktIban = parsed.kontaktIban === null ? null : compactIban(parsed.kontaktIban);
  const rechnungsIban = parsed.rechnungsIban === null ? null : compactIban(parsed.rechnungsIban);
  await withActor(actor, async (tx) => {
    // Eine Entscheidung gilt nur für das geprüfte Paar: ändert sich der Kontakt danach, passt sie nicht mehr (ibanAbgleich)
    const doc = await lockDocument(tx, documentId);
    // Erst am gebuchten Beleg: ein offener lässt sich löschen, die nur anhängbare Entscheidung hielte ihn per Fremdschlüssel fest
    if (!doc.lockedAt) throw new BankError("Welche IBAN gilt, entscheidest du nach dem Buchen des Belegs.");
    if (kontaktIban === null && wahl === "kontakt") {
      throw new BankError("Ohne IBAN im Kontakt lässt sich nur die IBAN aus der E-Rechnung bestätigen.");
    }
    const payee = (await documentPayees([documentId], tx)).get(documentId);
    if (!nochAktuell(payee, wahl, { kontaktIban, rechnungsIban })) throw new BankError(VERALTET);
    if (wahl === "e-rechnung" && rechnungsIbanDeaktiviert(ibanQuellen(payee))) {
      throw new BankError("Diese IBAN ist im Kontakt deaktiviert. Soll sie wieder gelten, speichere sie im Kontakt.");
    }
    await tx.insert(schema.documentIbanDecisions).values({ documentId, kontaktIban, rechnungsIban, wahl, decidedBy: actor });
  });
}

/**
 * „Im Kontakt speichern“ am Beleg (#915): die unbekannte IBAN der E-Rechnung als weitere oder bevorzugte Bankverbindung des
 * Lieferanten. Danach ist sie bekannt, und der Beleg ist nicht mehr gesperrt. Geht auch vor dem Buchen, weil es nur den
 * Kontakt ändert. Eine Entscheidung, die am Beleg noch gilt, bleibt. `kontakt` ist der, den die Person im Dialog gesehen hat, in dieser Version: In keinen anderen kommt die IBAN.
 */
export async function saveDocumentIban(actor: string, documentId: string, kontakt: GesehenerKontakt, input: NeueBankverbindungInput): Promise<void> {
  const neu = neueBankverbindungSchema.parse(input);
  await withActor(actor, async (tx) => {
    const { contactId } = await lockDocument(tx, documentId);
    if (!contactId) throw new BankError("Am Beleg hängt kein Kontakt, in den die IBAN kommen könnte.");
    if (contactId !== kontakt.id) throw new BankError("Der Lieferant am Beleg hat sich geändert. Bitte die Seite neu laden.");
    const check = await documentIbanCheck(documentId, tx);
    if (check.art === "keine" || check.art === "gleich" || check.rechnungsIban !== neu.iban) throw new BankError(VERALTET);
    // BT-84 muss keine IBAN sein (EN 16931) und kommt ungeprüft aus der E-Rechnung; in den Kontakt nur eine gültige
    if (!isValidIban(neu.iban)) throw new BankError("Die Bankverbindung aus der E-Rechnung ist keine gültige IBAN; in den Kontakt kommt sie so nicht.");
    await addKontaktBankverbindung(tx, kontakt, neu);
    // Eine überholte Entscheidung gegen diese IBAN schickte den Beleg sonst woandershin, als der Dialog sagt
    const ueberholt = check.entscheidung === null && (await ibanDecisions([documentId], tx)).has(documentId);
    if (ueberholt) {
      await tx
        .insert(schema.documentIbanDecisions)
        .values({ documentId, kontaktIban: neu.iban, rechnungsIban: neu.iban, wahl: "bankverbindung", decidedBy: actor });
    }
  });
}
