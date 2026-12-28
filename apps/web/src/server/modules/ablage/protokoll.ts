import { and, eq, isNull, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { headerOf, type ArchiveTarget } from "./einstellungen.ts";
import { fillPlaceholders, sendFile, type Platzhalter, type SendeErgebnis, type Sendung } from "./senden.ts";

/*
 * Eine Datei an das Ziel geben und das Ergebnis festhalten, für Rechnungen (lauf.ts) und Eingangsdokumente (eingang.ts)
 * gleich: je Rechnung bzw. Datei und Adresse eine Zeile, jeder weitere Versuch zählt sie hoch.
 */

/** Nach so vielen Fehlversuchen wiederholt der stündliche Lauf nicht mehr; „Jetzt übertragen“ und Speichern schon */
export const MAX_VERSUCHE = 24;

/** neu: nur noch nie versuchte (Anstoß nach einem Eingang); faellig: stündlich; alle: auch nach MAX_VERSUCHE */
export type Auswahl = "neu" | "faellig" | "alle";

export interface AblageErgebnis {
  uebertragen: number;
  fehler: number;
}

/** invoiceId null: ein Eingangsdokument, erkennbar an seiner Datei */
export async function speichern(
  actor: string,
  target: ArchiveTarget,
  invoiceId: string | null,
  file: { filename: string; sha256: string },
  ergebnis: SendeErgebnis,
) {
  const now = new Date();
  const link = ergebnis.ok && ergebnis.archiveId && target.linkTemplate ? target.linkTemplate.replaceAll("{id}", encodeURIComponent(ergebnis.archiveId)) : null;
  const werte = ergebnis.ok
    ? { status: "uebertragen" as const, httpStatus: ergebnis.httpStatus, archiveId: ergebnis.archiveId, link, error: null, deliveredAt: now }
    : { status: "fehler" as const, httpStatus: ergebnis.httpStatus, error: ergebnis.error.slice(0, 1000) };
  const d = schema.archiveDeliveries;
  await withActor(actor, (tx) =>
    tx
      .insert(d)
      .values({ invoiceId, url: target.url, filename: file.filename, sha256: file.sha256, attempts: 1, lastAttemptAt: now, ...werte })
      .onConflictDoUpdate({
        ...(invoiceId ? { target: [d.invoiceId, d.url] } : { target: [d.sha256, d.url], targetWhere: sql`${d.invoiceId} is null` }),
        set: { ...werte, filename: file.filename, sha256: file.sha256, attempts: sql`${d.attempts} + 1`, lastAttemptAt: now },
      }),
  );
}

/**
 * Liegt die Datei einer Rechnung schon als Eingangsdokument im Archiv (etwa als Beleg hochgeladen und danach als
 * Ausgangsrechnung übernommen), gilt sie als übertragen und geht nicht noch einmal (#1859). Ob das so war.
 */
export async function schonAlsEingang(actor: string, target: ArchiveTarget, invoiceId: string, file: { filename: string; sha256: string }) {
  const d = schema.archiveDeliveries;
  const [frueher] = await db
    .select()
    .from(d)
    .where(and(eq(d.url, target.url), eq(d.sha256, file.sha256), isNull(d.invoiceId), eq(d.status, "uebertragen")));
  if (!frueher) return false;
  const { httpStatus, archiveId, link, deliveredAt } = frueher;
  const werte = { status: "uebertragen" as const, httpStatus, archiveId, link, deliveredAt, error: null, filename: frueher.filename };
  await withActor(actor, (tx) =>
    tx
      .insert(d)
      .values({ ...werte, invoiceId, url: target.url, sha256: file.sha256 })
      .onConflictDoUpdate({ target: [d.invoiceId, d.url], set: { ...werte, sha256: file.sha256 } }),
  );
  return true;
}

/** Sendet eine Datei mit Kopfzeile und ausgefüllten Zusatzfeldern, hält das Ergebnis fest und zählt es */
export async function weitergeben(
  actor: string,
  target: ArchiveTarget,
  invoiceId: string | null,
  file: Sendung["file"] & { sha256: string },
  werte: Platzhalter,
  ergebnis: AblageErgebnis,
) {
  const gesendet = await sendFile({
    url: target.url,
    fileField: target.fileField,
    header: headerOf(target),
    fields: target.fields.map((field) => ({ name: field.name, value: fillPlaceholders(field.value, werte) })),
    file,
  });
  await speichern(actor, target, invoiceId, file, gesendet);
  if (gesendet.ok) ergebnis.uebertragen++;
  else ergebnis.fehler++;
}
