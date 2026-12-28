import { evatrMeldung, kontaktBankverbindungen } from "@haben/core";
import { and, asc, gte, lt } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { contactNameOf } from "../stammdaten/index.ts";
import { csv, iso, json } from "./csv.ts";
import type { ArchiveFile } from "./export-zip.ts";
import { berlinStart } from "./jahr.ts";

/*
 * Bankverbindungen (#915) und Versionen der Kontakte und Bestätigungen ihrer USt-IdNrn. beim BZSt (#1385) im Jahresarchiv. Die Versionen sind der Stand
 * beim Export, die Bestätigungen zählen nach dem Zeitpunkt der Anfrage in deutscher Zeit; der empfangene Datensatz ist der
 * Nachweis (UStAE 18e.1 Abs. 2 Sätze 3 bis 5) und steht unverändert in der Spalte „Antwort“. Aus yearFiles in export.ts, damit die lange
 * Funktion nicht weiter wächst.
 */

export const USTID_BESTAETIGUNGEN_HEADER = [
  "Zeitpunkt",
  "Kontakt",
  "Art",
  "Angefragte USt-IdNr.",
  "Eigene USt-IdNr.",
  "Name gesendet",
  "Straße gesendet",
  "PLZ gesendet",
  "Ort gesendet",
  "Status",
  "Meldung",
  "Gültig ab",
  "Gültig bis",
  "Name",
  "Straße",
  "PLZ",
  "Ort",
  "BZSt-ID",
  "Antwort",
  "Angefragt von",
  "Kontakt-ID",
  "ID",
];

export async function* kontaktFiles(year: number): AsyncGenerator<ArchiveFile> {
  const versions = await db.select().from(schema.contactVersions).orderBy(asc(schema.contactVersions.contactId), asc(schema.contactVersions.version));
  yield {
    path: "stammdaten/kontakt-versionen.csv",
    content: csv(
      ["Kontakt-ID", "Version", "Name", "Angelegt", "Daten (JSON)"],
      versions.map((v) => [v.contactId, v.version, String(v.data.name ?? ""), iso(v.createdAt), json(v.data)]),
    ),
    compress: true,
  };
  yield* bankverbindungFiles();
  yield* ustIdBestaetigungFiles(year);
}

/** Alle Bankverbindungen der Kontakte; in kontakte.csv steht nur die bevorzugte */
async function* bankverbindungFiles(): AsyncGenerator<ArchiveFile> {
  const c = schema.contacts;
  const kontakte = await db.select({ id: c.id, name: c.name, iban: c.iban, bankverbindungen: c.bankverbindungen }).from(c).orderBy(asc(c.name), asc(c.id));
  const zeilen = kontakte.flatMap((kontakt) => kontaktBankverbindungen(kontakt).map((b) => ({ kontakt, b })));
  if (zeilen.length === 0) return;
  yield {
    path: "stammdaten/kontakt-bankverbindungen.csv",
    content: csv(
      ["Kontakt", "IBAN", "BIC", "Kontoinhaber", "Bezeichnung", "Bevorzugt", "Aktiv", "Kontakt-ID"],
      zeilen.map(({ kontakt, b }) => [kontakt.name, b.iban, b.bic, b.kontoinhaber, b.bezeichnung, b.bevorzugt, b.aktiv, kontakt.id]),
    ),
    compress: true,
  };
}

async function* ustIdBestaetigungFiles(year: number): AsyncGenerator<ArchiveFile> {
  const b = schema.ustidBestaetigungen;
  const rows = await db
    .select({ bestaetigung: b, kontakt: contactNameOf(b.contactId) })
    .from(b)
    .where(and(gte(b.anfrageZeitpunkt, berlinStart(year)), lt(b.anfrageZeitpunkt, berlinStart(year + 1))))
    .orderBy(asc(b.anfrageZeitpunkt), asc(b.createdAt), asc(b.id));
  if (!rows.length) return;
  yield {
    path: "stammdaten/ustid-bestaetigungen.csv",
    content: csv(
      USTID_BESTAETIGUNGEN_HEADER,
      rows.map(({ bestaetigung: z, kontakt }) => [
        iso(z.anfrageZeitpunkt),
        kontakt,
        z.art,
        z.angefragteUstid,
        z.anfragendeUstid,
        z.firmenname,
        z.strasse,
        z.plz,
        z.ort,
        z.status,
        evatrMeldung(z),
        z.gueltigAb,
        z.gueltigBis,
        z.ergFirmenname,
        z.ergStrasse,
        z.ergPlz,
        z.ergOrt,
        z.bzstId,
        z.antwort,
        z.createdBy,
        z.contactId,
        z.id,
      ]),
    ),
    compress: true,
  };
}
