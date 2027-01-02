import { and, asc, desc, gt, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { chainHead, formatPruefwert } from "../auswertungen/index.ts";
import { BOM, csvLine, iso, json } from "./csv.ts";
import type { ArchivLeser } from "./export-readme.ts";
import { berlinStart } from "./jahr.ts";

// Änderungsprotokoll des Jahresarchivs: audit.csv ohne Geheimnisse und der Prüfwert der Hash-Kette

const encoder = new TextEncoder();

/** Felder, die nie ins Archiv dürfen (das Audit-Log früher Versionen enthielt sie noch) */
const SECRET_KEYS = new Set(["ciphertext", "pin_ciphertext", "calendar_token_hash"]);

const UNTERLAGE = ["label", "filename", "sha256", "size", "audit_zufall"] as const;

/**
 * Die Steuerberatung lädt das Archiv herunter und sieht Notizen am Kontakt (#2378) und Unterlagen an Kontakt (#4066) und
 * Darlehen (#325) nicht; was darin steht, bleibt im Audit-Log. Auch Prüfsumme und Größe der Datei fehlen, und
 * der Zufallswert, ohne den sich der Inhalt nicht am Hash der Zeile prüfen lässt.
 */
const OWNER_ONLY: Record<string, readonly string[]> = { contact_notes: ["text", "audit_zufall"], contact_files: UNTERLAGE, loan_files: UNTERLAGE };

/**
 * Tabellen, deren Werte die Steuerberatung im Änderungsprotokoll sieht: Buchhaltung und Stammdaten, die auch sonst in ihrem
 * Archiv stehen. Eine neue Tabelle fehlt hier zunächst und bleibt damit ohne Werte. Nicht aufnehmen: Einstellungen, Zugänge,
 * Lohn, Angebote und was zu Rechnungsentwürfen gehört (`invoice_lines`, `invoice_attachments`; die Positionen stehen in der PDF).
 */
const FUER_STEUERBERATUNG = new Set([
  ...["accounting_transitions", "allocation_files", "allocation_notes", "allocations", "app_versions", "asset_depreciations", "assets"],
  ...["bank_accounts", "bank_duplicate_decisions", "bank_import_transactions", "bank_imports", "bank_manual_entries", "bank_manual_entry_references"],
  ...["bank_neutralizations", "bank_opening_balances", "bank_statement_cancellations", "bank_statement_transactions", "bank_statements"],
  ...["bank_transactions", "betriebe", "cash_entries", "cash_entry_files", "company", "contact_notes", "contact_versions", "contacts", "cost_centers"],
  ...["datev_bookings", "datev_personenkonten", "document_amounts", "document_cancellations", "document_settlements", "document_splits", "documents"],
  ...["dunnings", "exchange_rates", "input_tax_adjustments", "invoice_post_attachments", "invoice_settlements", "invoice_withdrawals", "invoices"],
  ...["journal_entries"],
  ...["journal_umstellung", "kleinunternehmer_changes", "own_accounts", "pauschalen", "reserved_ledger_accounts", "seal_formats", "seals"],
  ...["vat_extensions", "vat_frequencies", "vat_items_since", "vat_return_filings", "vat_returns", "write_offs", "year_closings", "zm_filings"],
]);

/** Der Wert für die Steuerberatung; null, wenn er für sie nicht bestimmt ist, bei Rechnungen der Stand als Entwurf */
function fuerSteuerberatung(table: string, value: unknown): unknown {
  if (!FUER_STEUERBERATUNG.has(table)) return null;
  if (table === "invoices" && (value as { status?: unknown } | null)?.status === "draft") return null;
  if (table === "seals") return siegelFuerSteuerberatung(value);
  return value;
}

/** Über den Digest ließe sich ein Wert durch Probieren bestätigen: Er bleibt nur, wo auch die Werte der Tabelle stehen */
function siegelFuerSteuerberatung(value: unknown): unknown {
  const siegel = value as { table_name?: string } | null;
  if (!siegel || FUER_STEUERBERATUNG.has(siegel.table_name ?? "")) return value;
  return { ...siegel, digest: null };
}

function withoutSecrets(table: string, value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value as Record<string, unknown>).filter(([key]) => !SECRET_KEYS.has(key));
  const hidden = OWNER_ONLY[table];
  if (hidden) return Object.fromEntries(entries.filter(([key]) => !hidden.includes(key)));
  // Vom Zertifikat nur die unkritischen Metadaten
  if (table === "elster_certificates") {
    return Object.fromEntries(entries.filter(([key]) => ["id", "filename", "valid_until", "active", "uploaded_at"].includes(key)));
  }
  return Object.fromEntries(entries);
}

const yearOfAudit = (year: number) => sql`${schema.auditLog.at} >= ${berlinStart(year)} and ${schema.auditLog.at} < ${berlinStart(year + 1)}`;

/**
 * In der Reihenfolge der Hash-Kette; Nr. ist die laufende ID, Ketten-Nr. die Position in der Kette. Für die Steuerberatung
 * bleibt jede Zeile mit ihrer Ketten-Nr. stehen; Werte fehlen, wo sie nicht für sie bestimmt sind, und die Hashes ganz: An
 * ihnen ließe sich ein fehlender Wert durch Probieren bestätigen.
 */
export async function* auditCsv(year: number, leser: ArchivLeser = "inhaber", kennungen?: Set<string>): AsyncGenerator<Uint8Array> {
  yield encoder.encode(
    BOM +
      csvLine([
        "Zeitpunkt",
        "Benutzer",
        "Tabelle",
        "Zeilen-ID",
        "Aktion",
        "Alter Wert (JSON)",
        "Neuer Wert (JSON)",
        "Nr.",
        "Ketten-Nr.",
        "Vorgänger-Hash",
        "Hash",
      ]),
  );
  const wert = (table: string, value: unknown) => json(withoutSecrets(table, leser === "steuerberatung" ? fuerSteuerberatung(table, value) : value));
  const hash = (value: Buffer) => (leser === "steuerberatung" ? "" : value.toString("hex"));
  let after = 0;
  for (;;) {
    const rows = await db
      .select()
      .from(schema.auditLog)
      .where(and(gt(schema.auditLog.seq, after), yearOfAudit(year)))
      .orderBy(asc(schema.auditLog.seq))
      .limit(1000);
    if (rows.length === 0) return;
    for (const row of rows) if (row.actor) kennungen?.add(row.actor);
    yield encoder.encode(
      rows
        .map((r) =>
          csvLine([
            iso(r.at),
            r.actor,
            r.tableName,
            r.rowId,
            r.action,
            wert(r.tableName, r.oldValue),
            wert(r.tableName, r.newValue),
            r.id,
            r.seq,
            hash(r.prevHash),
            hash(r.rowHash),
          ]),
        )
        .join(""),
    );
    after = rows.at(-1)!.seq;
  }
}

/**
 * Kopf der Kette beim Erstellen und letzter Eintrag des Jahres, zum Aufbewahren außerhalb des Servers. Für die
 * Steuerberatung fehlt er wie die Hashes in audit.csv.
 */
export async function pruefwertText(year: number, now: Date, leser: ArchivLeser = "inhaber"): Promise<string> {
  if (leser === "steuerberatung") return "Der Prüfwert des Änderungsprotokolls steht im Jahresarchiv, das der Inhaber lädt.\n";
  const [head, [last]] = await Promise.all([
    chainHead(),
    db
      .select({ seq: schema.auditLog.seq, hash: schema.auditLog.rowHash })
      .from(schema.auditLog)
      .where(yearOfAudit(year))
      .orderBy(desc(schema.auditLog.seq))
      .limit(1),
  ]);
  return [
    `Prüfwert des Änderungsprotokolls`,
    ``,
    `Beim Erstellen dieses Archivs (${now.toISOString()}):`,
    head ? formatPruefwert(head) : "keiner",
    ``,
    `Letzter Eintrag des Jahres ${year}:`,
    last ? formatPruefwert({ seq: last.seq, hash: last.hash.toString("hex") }) : "keiner",
    ``,
    `In Haben unter Einstellungen › Prüfung und Betrieb › Änderungsprotokoll prüfen einfügen und vergleichen.`,
    `Stimmt der Wert, sind Audit-Log und festgeschriebene Daten bis zu diesem Eintrag unverändert.`,
    ``,
  ].join("\n");
}
