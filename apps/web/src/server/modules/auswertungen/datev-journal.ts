import { createHash } from "node:crypto";
import { datevSteuerstapel } from "@haben/import";
import type { Kontenrahmen } from "@haben/core";
import { and, asc, gte, inArray, lt } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { datevZeilen } from "../buchhaltung/index.ts";
import { datevVorgaenge } from "./datev-vorgaenge.ts";
import { direktbuchungsNotizen, sonstigeErtragsZuordnungen } from "./datev-zuordnungen.ts";

export class DatevExportError extends UserError {}

/** Gemeinsame Grundlage für den Download und die Sicherung, ohne Vergabe oder Festschreibung von Personenkonten. */
export async function datevJournal(year: number, start: string, end: string, standard: Kontenrahmen) {
  const entries = await db
    .select()
    .from(schema.journalEntries)
    .where(and(gte(schema.journalEntries.date, start), lt(schema.journalEntries.date, end)))
    .orderBy(asc(schema.journalEntries.date), asc(schema.journalEntries.createdAt), asc(schema.journalEntries.id));
  // Kontenrahmen des Jahres aus den Buchungen: Nach einem Wechsel bleibt das Vorjahr im alten Rahmen exportierbar
  const rahmen = [...new Set(entries.map((e) => e.kontenrahmen))].sort();
  if (rahmen.length > 1) {
    throw new DatevExportError(`Im Jahr ${year} gibt es Buchungen in ${rahmen.join(" und ")}. Ein DATEV-Stapel hat nur einen Kontenrahmen.`);
  }
  const kontenrahmen = rahmen[0] ?? standard;
  const byEntry = await zeilenJeBuchung(entries);
  const vorgaenge = await datevVorgaenge(entries);
  const storniert = await stornierte(entries.map((e) => e.id));
  const sonstigeErtraege = await sonstigeErtragsZuordnungen(entries);
  const notizen = await direktbuchungsNotizen(entries);
  const journal = entries.map((e) => {
    const vorgang = vorgaenge.get(e.sourceId);
    return {
      id: e.id,
      reversesId: e.reversesId,
      storniert: storniert.has(e.id),
      // Die Eröffnung und offene Posten, die nur in ihr stehen, bleiben auf dem Sammelkonto (#452)
      eroeffnung: e.sourceType === "eroeffnung" || vorgang?.inEroeffnung === true,
      date: e.date,
      description: e.description,
      note: e.sourceType === "allocation" ? notizen.get(e.sourceId) : undefined,
      voucher: vorgang?.voucher ?? "",
      locked: e.lockedAt !== null,
      sonstigerErtrag: e.sourceType === "allocation" && sonstigeErtraege.has(e.sourceId),
      anlage: e.sourceType === "asset",
      lines: exportZeilen(kontenrahmen, byEntry.get(e.id) ?? []),
      bezug: vorgang?.bezug ?? null,
      contactId: vorgang?.contactId ?? null,
    };
  });
  return { kontenrahmen, journal };
}

export async function zeilenJeBuchung(entries: { id: string }[]) {
  const lines = entries.length
    ? await db
        .select()
        .from(schema.journalLines)
        .where(
          inArray(
            schema.journalLines.entryId,
            entries.map((e) => e.id),
          ),
        )
    : [];
  const byEntry = new Map<string, typeof lines>();
  for (const line of lines) {
    const gruppe = byEntry.get(line.entryId);
    if (gruppe) gruppe.push(line);
    else byEntry.set(line.entryId, [line]);
  }
  return byEntry;
}

/** Die Zeilen eines Journaleintrags für den Stapel; Steuerzeilen tragen KOST1 (#484), DATEV führt sie dort nicht */
export function exportZeilen(kontenrahmen: Kontenrahmen, zeilen: readonly (typeof schema.journalLines.$inferSelect)[]) {
  return datevZeilen(
    kontenrahmen,
    zeilen.map(({ account, debit, credit, taxCode, kost1, kost2, euerGruppierung }) => ({ account, debit, credit, taxCode, kost1, kost2, euerGruppierung })),
  );
}

/** Buchungen, die eine Gegenbuchung haben, auch in einem anderen Jahr */
async function stornierte(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db.select({ id: schema.journalEntries.reversesId }).from(schema.journalEntries).where(inArray(schema.journalEntries.reversesId, ids));
  return new Set(rows.flatMap((r) => (r.id ? [r.id] : [])));
}

/** Die Vorschau nennt nur die Ausnahmen. Ändert sich die Liste, muss die Kanzlei die neue Liste bekommen. */
export function steuerstapel(journal: Awaited<ReturnType<typeof datevJournal>>["journal"], kr: Kontenrahmen) {
  const { entries, getrennt } = datevSteuerstapel(journal, kr);
  const buchungen = getrennt.map(({ id, date, description, voucher }) => ({ id, date, description, voucher }));
  const stand = createHash("sha256").update(JSON.stringify(buchungen)).digest("hex");
  return { entries, vorschau: { buchungen, stand } };
}
