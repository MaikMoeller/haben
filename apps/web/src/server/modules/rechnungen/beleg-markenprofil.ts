import type { Seller } from "@haben/dokumente";
import { eq } from "drizzle-orm";
import { texteNachProfilwechsel } from "../../../lib/standard-texte.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { kontaktMarkenprofil, markenprofilProblem, mitMarkenBelegtexten, standardTexte, type Company } from "../stammdaten/index.ts";
import { InvoiceError } from "./invoice-error.ts";

/*
 * Markenprofil eines Belegs (#245), nach dem Muster des Zahlungskontos (beleg-bankverbindung.ts): Der Entwurf nennt es in
 * letterhead_profile_id, der festgeschriebene Beleg in seinem Verkäufer (seller.profil).
 */

/**
 * Markenprofil eines Rechnungs- oder Angebotsentwurfs beim Speichern. Gewählt (auch null = Standardprofil) gilt die
 * Wahl. Ohne Angabe, etwa über die API oder bei Abo-Rechnungen, bleibt das bisherige; ein neuer Entwurf oder ein anderer
 * Kunde bekommt das Profil des Kontakts.
 */
export async function markenprofilFuerEntwurf(
  tx: Tx,
  gewaehlt: string | null | undefined,
  contactId: string | null,
  bisher: { letterheadProfileId: string | null; contactId: string | null } | null,
  fehler: (meldung: string) => Error,
): Promise<string | null> {
  if (gewaehlt !== undefined) {
    const problem = await markenprofilProblem(tx, gewaehlt);
    if (problem) throw fehler(problem);
    return gewaehlt;
  }
  if (bisher && bisher.contactId === contactId) return bisher.letterheadProfileId;
  return kontaktMarkenprofil(tx, contactId);
}

/**
 * Einleitung und Hinweis eines Entwurfs, der über die API ohne neue Texte an einen anderen Kunden geht: Mit dessen Markenprofil
 * (markenprofilFuerEntwurf) kommen seine Standardtexte, wie beim Wählen im Editor; Selbstgeschriebenes bleibt.
 */
export async function texteNachKundenwechsel(
  belegart: "rechnung" | "angebot",
  entwurf: { intro: string; note: string; letterheadProfileId: string | null },
  contactId: string | null | undefined,
): Promise<{ intro: string; note: string }> {
  const [bisher, neu] = await Promise.all([
    standardTexte(belegart, entwurf.letterheadProfileId),
    kontaktMarkenprofil(db, contactId).then((profil) => standardTexte(belegart, profil)),
  ]);
  return texteNachProfilwechsel(entwurf, bisher, neu);
}

/** Markenprofil des Entwurfs (#245); Storno und Korrektur behalten das der Rechnung, solange es das Profil gibt */
export async function rechnungsentwurfMarkenprofil(
  tx: Tx,
  values: { contactId: string | null },
  gewaehlt: string | null | undefined,
  bisher: { letterheadProfileId: string | null; contactId: string | null } | null,
  correctsId?: string | null,
): Promise<string | null> {
  if (correctsId && gewaehlt === undefined) {
    const [original] = await tx
      .select({ letterheadProfileId: schema.invoices.letterheadProfileId, seller: schema.invoices.seller })
      .from(schema.invoices)
      .where(eq(schema.invoices.id, correctsId));
    const profil = original ? await uebernommenesMarkenprofil(tx, original) : undefined;
    if (profil !== undefined) return profil;
  }
  return markenprofilFuerEntwurf(tx, gewaehlt, values.contactId, bisher, (m) => new InvoiceError(m));
}

/**
 * Markenprofil, das eine Kopie, eine Stornorechnung, eine Korrektur oder die Rechnung aus einem Angebot vom Original
 * übernimmt. Gibt es das Profil nicht mehr: undefined, dann gilt das des Kontakts.
 */
export async function uebernommenesMarkenprofil(
  q: Db | Tx,
  original: { letterheadProfileId: string | null; seller: Pick<Seller, "profil"> | null },
): Promise<string | null | undefined> {
  const profil = profilDesBelegs(original);
  if (profil === null) return null;
  return (await markenprofilProblem(q, profil)) === null ? profil : undefined;
}

/** Profil, mit dessen Gestaltung ein Beleg erscheint: am Entwurf gewählt oder beim Festschreiben im Verkäufer festgehalten */
export function profilDesBelegs(beleg: { letterheadProfileId?: string | null; seller?: Pick<Seller, "profil"> | null }): string | null {
  return beleg.seller?.profil?.id ?? beleg.letterheadProfileId ?? null;
}

/** Firmendaten mit den Belegtexten der Marke des Belegs (#245), für die Sätze unter der Summe (beleg-platzhalter.ts) */
export function belegSaetze(q: Db | Tx, company: Company, beleg: Parameters<typeof profilDesBelegs>[0]): Promise<Company> {
  return mitMarkenBelegtexten(q, company, profilDesBelegs(beleg));
}
