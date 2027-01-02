import { between, desc, eq, inArray, sql } from "drizzle-orm";
import { LEGACY_SOURCE } from "../../../lib/altbestand.ts";
import { zugangName } from "../../zugang-name.ts";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import type { LegacyFileState, LegacySource } from "../../db/schema.ts";
import { UserError } from "../../errors.ts";
import { ohneBelegGrund, ohneDateiBestaetigbar } from "./ohne-datei.ts";
import { yearEnd, yearStart } from "./jahr.ts";

/*
 * Dateistand archivierter Belege (#345), gemeinsam für Importfortschritt, Belegansicht, Abgleich und Export. Die Zeilen in
 * legacy_file_states werden nur angehängt; es gilt die jüngste je Beleg. Die Archivkopie in lexoffice_vouchers bleibt
 * unverändert. Wie sevDesk die Zustände liefert, steht in packages/import/src/sevdesk/dateistand.ts.
 */

export class FileStateError extends UserError {}

/** Wie ein Beleg im Abgleich zählt */
export type LegacyFileStatus =
  /** Datei da, nichts Erwartetes fehlt */
  | "vollstaendig"
  /** Buchung ohne Beleg aus der Quelle (raw.ohneBeleg, etwa Lexoffice-Sicherung oder Accountable) */
  | "ohne_beleg"
  /** keine Datei, ohne Feststellung (andere Quellen, sevDesk-Abrufe vor #345) */
  | "ohne_datei"
  /** sevDesk nennt keine Datei, noch niemand hat das geprüft */
  | "ohne_datei_offen"
  /** von Hand geprüft: keine Datei (sevDesk-Abruf oder Accountable ohne Einzelbeleg) */
  | "ohne_datei_bestaetigt"
  | "abruf_fehlgeschlagen"
  | "anhang_fehlt";

export const FILE_STATUS_LABELS: Record<LegacyFileStatus, string> = {
  vollstaendig: "Datei vorhanden",
  ohne_beleg: "Buchung ohne Beleg",
  ohne_datei: "ohne Datei",
  ohne_datei_offen: "laut sevDesk ohne Datei, nicht bestätigt",
  ohne_datei_bestaetigt: "ohne Datei, bestätigt",
  abruf_fehlgeschlagen: "Datei erwartet, Abruf fehlgeschlagen",
  anhang_fehlt: "Anhang fehlt",
};

/** Beschriftung je Zeile in legacy_file_states (Verlauf, Export) */
export const FILE_STATE_LABELS: Record<LegacyFileState, string> = {
  ohne_datei: "laut sevDesk ohne Datei",
  abruf_fehlgeschlagen: "Datei erwartet, Abruf fehlgeschlagen",
  anhang_fehlt: "Anhang fehlt",
  bestaetigt_ohne_datei: "ohne Datei bestätigt",
  bestaetigung_zurueckgenommen: "Bestätigung zurückgenommen",
  nachgeladen: "Datei nachgeladen",
  kein_anhang: "Anhang entfällt, die Quelle führt keinen",
};

/** Ein Beleg dieses Stands braucht noch Arbeit, bevor das Jahr vollständig ist */
export const OPEN_FILE_STATUSES: ReadonlySet<LegacyFileStatus> = new Set(["ohne_datei", "ohne_datei_offen", "abruf_fehlgeschlagen", "anhang_fehlt"]);

export function legacyFileStatus(latest: LegacyFileState | null, files: number, ohneBeleg: boolean): LegacyFileStatus {
  // Eine Bestätigung steht über dem Merkmal aus dem Import, sonst bliebe sie unsichtbar; ohne Bestätigung bleibt es beim Merkmal
  if (latest === "bestaetigt_ohne_datei") return "ohne_datei_bestaetigt";
  if (ohneBeleg) return "ohne_beleg";
  switch (latest) {
    case "abruf_fehlgeschlagen":
      return "abruf_fehlgeschlagen";
    case "anhang_fehlt":
      return "anhang_fehlt";
    // Die Datei der Vorlage (#1128) kann nach der Feststellung ankommen
    case "ohne_datei":
    // Nach einer Rücknahme (#1317) gilt der Beleg wieder als offen: Mit Datei vollständig, sonst derselbe Stand wie vor
    // der Bestätigung. Nicht „ohne_datei“: der lädt nicht zum erneuten Bestätigen ein (canConfirmWithoutFile).
    case "bestaetigung_zurueckgenommen":
      return files > 0 ? "vollstaendig" : "ohne_datei_offen";
    default:
      return files > 0 ? "vollstaendig" : "ohne_datei";
  }
}

/** Jüngster Stand eines Belegs als SQL, für Listen und Abgleich; `alias` ist die Tabelle lexoffice_vouchers */
export function latestFileStateSql(alias: string) {
  return sql<LegacyFileState | null>`${sql.raw(`(select s.state from legacy_file_states s where s.voucher_id = ${alias}.id order by s.created_at desc, s.id desc limit 1)`)}`;
}

/** Wie viele Belege je Stand, für Abgleich und Oberfläche */
export function fileCounts(statuses: readonly LegacyFileStatus[]) {
  const n = (status: LegacyFileStatus) => statuses.filter((s) => s === status).length;
  return {
    ohneDatei: n("ohne_datei"),
    ohneDateiOffen: n("ohne_datei_offen"),
    ohneDateiBestaetigt: n("ohne_datei_bestaetigt"),
    abrufFehlgeschlagen: n("abruf_fehlgeschlagen"),
    anhangFehlt: n("anhang_fehlt"),
  };
}

/** Punkt „Jeder Beleg hat eine Datei“ im Abgleich: jeder offene Stand einzeln, bestätigt dateilose nur als Hinweis */
export function fileCheck(statuses: readonly LegacyFileStatus[]): { ok: boolean; label: string; detail: string } {
  const c = fileCounts(statuses);
  const open = [
    c.abrufFehlgeschlagen > 0 ? `${c.abrufFehlgeschlagen} Abruf fehlgeschlagen` : "",
    c.ohneDateiOffen > 0 ? `${c.ohneDateiOffen} laut sevDesk ohne Datei, nicht bestätigt` : "",
    c.ohneDatei > 0 ? `${c.ohneDatei} ohne Datei` : "",
    c.anhangFehlt > 0 ? `${c.anhangFehlt} mit fehlendem Anhang` : "",
  ].filter(Boolean);
  const confirmed = c.ohneDateiBestaetigt > 0 ? `${c.ohneDateiBestaetigt} ohne Datei (bestätigt)` : "";
  return {
    ok: open.length === 0,
    label: "Jeder Beleg hat eine Datei",
    detail: open.length > 0 ? [...open, confirmed].filter(Boolean).join(", ") : confirmed ? `${confirmed}, übrige mit Datei` : "alle mit Datei",
  };
}

/** Jüngster Stand je Beleg */
export async function latestFileStates(voucherIds: string[], tx: Tx | typeof db = db): Promise<Map<string, LegacyFileState>> {
  if (voucherIds.length === 0) return new Map();
  const rows = await tx
    .selectDistinctOn([schema.legacyFileStates.voucherId], { voucherId: schema.legacyFileStates.voucherId, state: schema.legacyFileStates.state })
    .from(schema.legacyFileStates)
    .where(inArray(schema.legacyFileStates.voucherId, voucherIds))
    .orderBy(schema.legacyFileStates.voucherId, desc(schema.legacyFileStates.createdAt), desc(schema.legacyFileStates.id));
  return new Map(rows.map((r) => [r.voucherId, r.state]));
}

/** Warum ein offener Posten ohne Datei nicht übernommen werden kann, nach seinem Dateistand und seiner Quelle */
export function takeoverFileIssue(state: LegacyFileState | null, source: LegacySource, rawQuelle: unknown = null): string | null {
  if (source === "papierkram" && state === "anhang_fehlt")
    return "Papierkram führt Originalanhänge. Prüfe sie anhand der Quelle und ergänze fehlende Dateien in der Belegansicht.";
  if (source === "papierkram" && state === "abruf_fehlgeschlagen")
    return "Die Originaldatei aus Papierkram fehlt. Rufe sie erneut ab oder reiche sie in der Belegansicht nach.";
  const backup = source === "lexoffice" && rawQuelle === "lexware-web";
  // Zu eigenen Rechnungen lädt das Skript kein XML, zu empfangenen kam keins; nachreichen geht bei beiden (#4515)
  if (state === "anhang_fehlt" && backup)
    return "Das XML der E-Rechnung fehlt. Lade es in Lexware Office herunter und reiche es am Beleg unter „Dateistand“ nach.";
  if (state === "abruf_fehlgeschlagen" || state === "anhang_fehlt") {
    const next = backup ? "Eine neue Sicherung mit der fehlenden Datei importieren." : "Im Umzug „Erneut abrufen“ wählen.";
    if (state === "anhang_fehlt") return `Das XML der E-Rechnung fehlt. ${next}`;
    const issue = backup ? "Datei fehlt in der Sicherung." : `Datei erwartet, Abruf aus ${LEGACY_SOURCE[source].product} fehlgeschlagen.`;
    return `${issue} ${next}`;
  }
  if (state === "ohne_datei") return "laut sevDesk ohne Datei – in sevDesk prüfen, dann in der Belegansicht bestätigen und in Haben von Hand erfassen";
  if (state === "bestaetigt_ohne_datei") return "ohne Datei (bestätigt) – in Haben von Hand erfassen";
  // Nach einer Rücknahme gilt wieder der offene Stand, sonst fiele der Hinweis still weg (#1317)
  if (state === "bestaetigung_zurueckgenommen") return "ohne Datei, Bestätigung zurückgenommen – prüfen, dann erneut bestätigen und in Haben von Hand erfassen";
  return null;
}

type Finding = { state: LegacyFileState; role: "pdf" | "xml" | "anhang" | "vorlage" | "datev-export" | null; sourceFileId: string | null; message: string };

/** Hängt einen Stand an, wenn er sich vom jüngsten unterscheidet; true, wenn eine Zeile entstand */
export async function recordFileState(tx: Tx, voucherId: string, finding: Finding, by: { actor: string; importId: string | null }): Promise<boolean> {
  const [latest] = await tx
    .select({ state: schema.legacyFileStates.state, role: schema.legacyFileStates.role, sourceFileId: schema.legacyFileStates.sourceFileId })
    .from(schema.legacyFileStates)
    .where(eq(schema.legacyFileStates.voucherId, voucherId))
    .orderBy(desc(schema.legacyFileStates.createdAt), desc(schema.legacyFileStates.id))
    .limit(1);
  if (latest && latest.state === finding.state && latest.role === finding.role && latest.sourceFileId === finding.sourceFileId) return false;
  await tx.insert(schema.legacyFileStates).values({ voucherId, importId: by.importId, createdBy: by.actor, ...finding });
  return true;
}

/**
 * Eine Person hat geprüft, dass der Beleg keine Datei hat. Erlaubt sind Belege aus sevDesk, aus dem Accountable-Stapel und
 * Buchungen ohne Beleg aus der Lexoffice-Sicherung (ohneDateiBestaetigbar), nie Rechnung oder Gutschrift: deren
 * Original-PDF ist Pflicht. Verlangt ist der offene Stand „ohne Datei“; ein fehlgeschlagener Abruf und ein schon
 * bestätigter Beleg lassen sich nicht wegbestätigen.
 */
export async function confirmWithoutFile(actor: string, voucherId: string, note: string): Promise<void> {
  await withActor(actor, async (tx) => {
    // Sperrt den Beleg gegen eine gleichzeitige Bestätigung
    const [voucher] = await tx
      .select({
        source: schema.lexofficeVouchers.source,
        lexofficeId: schema.lexofficeVouchers.lexofficeId,
        type: schema.lexofficeVouchers.type,
        ohneBeleg: sql<boolean>`coalesce((${schema.lexofficeVouchers.raw}->>'ohneBeleg')::boolean, false)`,
        rawQuelle: sql<string | null>`${schema.lexofficeVouchers.raw}->>'quelle'`,
        guid: sql<string | null>`${schema.lexofficeVouchers.raw}->>'guid'`,
        documentPresent: sql<boolean | null>`(${schema.lexofficeVouchers.raw}->>'documentPresent')::boolean`,
      })
      .from(schema.lexofficeVouchers)
      .where(eq(schema.lexofficeVouchers.id, voucherId))
      .for("update");
    if (!voucher) throw new FileStateError("Beleg nicht gefunden.");
    const [latest] = await tx
      .select({ state: schema.legacyFileStates.state })
      .from(schema.legacyFileStates)
      .where(eq(schema.legacyFileStates.voucherId, voucherId))
      .orderBy(desc(schema.legacyFileStates.createdAt), desc(schema.legacyFileStates.id))
      .limit(1);
    const pdfRequired =
      (voucher.source === "sevdesk" && !voucher.lexofficeId.startsWith("voucher/")) ||
      ((voucher.source === "accountable" || voucher.source === "lexoffice") && voucher.type !== "purchaseinvoice");
    if (latest?.state === "abruf_fehlgeschlagen" || latest?.state === "anhang_fehlt") {
      const reload = takeoverFileIssue(latest.state, voucher.source, voucher.rawQuelle);
      if (pdfRequired) throw new FileStateError(`Rechnungen und Gutschriften brauchen ihr Original-PDF. ${reload}`);
      if (voucher.source === "sevdesk" && latest.state === "abruf_fehlgeschlagen") {
        throw new FileStateError("sevDesk nennt zu diesem Beleg eine Datei. Im Umzug „Erneut abrufen“ wählen.");
      }
      throw new FileStateError(reload!);
    }
    if (pdfRequired)
      throw new FileStateError("Rechnungen und Gutschriften brauchen ihr Original-PDF; ein fehlendes PDF lässt sich nicht als „ohne Datei“ bestätigen.");
    if (voucher.source === "accountable" && voucher.guid)
      throw new FileStateError(
        "Diese Buchung hat eine Beleg-GUID; die Datei fehlt nur im Export. Ein einzelner Beleg kann also existieren, das Bestätigen ohne Datei ist hier nicht vorgesehen.",
      );
    if (voucher.source === "accountable" && voucher.documentPresent === true)
      throw new FileStateError("Accountable meldet zu dieser Buchung „Dokument vorhanden“; ein Einzelbeleg existiert, er hängt nur nicht an dieser Buchung.");
    // Nur eine Buchung ohne Beleg hatte in der Quelle nie ein Belegbild; fehlt die Datei nur im Export, ist das keine Aussage
    if (voucher.source === "lexoffice" && !voucher.ohneBeleg)
      throw new FileStateError(
        voucher.rawQuelle === "lexware-web"
          ? "Diese Buchung führt die Sicherung als Buchung mit Beleg; die Datei fehlt nur im Export, das lässt sich hier nicht bestätigen."
          : "Lexware Office führt diesen Vorgang als Buchung mit Beleg. Eine Bestätigung ohne Datei ist dafür nicht vorgesehen.",
      );
    if (!ohneDateiBestaetigbar(voucher)) throw new FileStateError(`Aus der Quelle ${voucher.source} lassen sich keine Belege ohne Datei bestätigen.`);
    const [{ files } = { files: 0 }] = await tx
      .select({ files: sql<number>`count(*)::int` })
      .from(schema.lexofficeVoucherFiles)
      .where(eq(schema.lexofficeVoucherFiles.voucherId, voucherId));
    if (Number(files) > 0) throw new FileStateError("Der Beleg hat eine Datei.");
    if (latest?.state === "bestaetigt_ohne_datei") throw new FileStateError("Schon bestätigt.");
    // Aus dem Accountable-Stapel und der Lexoffice-Sicherung kommt kein Abruf, dort gibt es keinen Stand: das Merkmal ohneBeleg genügt.
    // Nach einer Rücknahme ist der Beleg wieder offen; ohne diesen Fall wäre der Knopf da, der Klick aber abgewiesen (#1317)
    const standOffen =
      latest?.state === "ohne_datei" ||
      latest?.state === "bestaetigung_zurueckgenommen" ||
      (latest?.state == null && (voucher.source === "accountable" || voucher.source === "lexoffice") && voucher.ohneBeleg);
    if (!standOffen) throw new FileStateError("Erst ein Abruf aus sevDesk stellt fest, ob der Beleg eine Datei nennt.");
    const text = note.trim();
    const herkunft =
      voucher.source === "accountable" ? "Accountable-Stapel" : voucher.source === "lexoffice" ? "Lexware-Office-Sicherung" : "In sevDesk geprüft";
    await tx.insert(schema.legacyFileStates).values({
      voucherId,
      importId: null,
      state: "bestaetigt_ohne_datei",
      message: text
        ? `${herkunft}: ${text}`
        : voucher.source === "accountable"
          ? "Accountable-Stapel: keine Beleg-GUID, kein Belegbild vorhanden."
          : voucher.source === "lexoffice"
            ? "Lexware-Office-Sicherung: Buchung ohne Beleg, kein Belegbild in der Quelle."
            : "In sevDesk geprüft: keine Datei hinterlegt.",
      createdBy: actor,
    });
  });
}

/**
 * Nimmt eine Bestätigung „ohne Datei“ mit Grund zurück (#1317). Wie beim Bestätigen entsteht eine neue Zeile; die
 * Bestätigung selbst bleibt stehen, legacy_file_states wird nie geändert. Erlaubt ist das nur, solange sie die jüngste
 * Zeile ist: eine Rechnung oder Gutschrift war nie bestätigbar und lässt sich deshalb auch nicht zurücknehmen.
 */
export async function revokeFileConfirmation(actor: string, voucherId: string, reason: string): Promise<void> {
  const text = reason.trim();
  if (!text) throw new FileStateError("Die Rücknahme braucht einen Grund.");
  if (text.length > 500) throw new FileStateError("Der Grund der Rücknahme ist zu lang (höchstens 500 Zeichen).");
  await withActor(actor, async (tx) => {
    // Sperrt den Beleg gegen eine gleichzeitige Bestätigung oder Rücknahme
    const [voucher] = await tx
      .select({ id: schema.lexofficeVouchers.id })
      .from(schema.lexofficeVouchers)
      .where(eq(schema.lexofficeVouchers.id, voucherId))
      .for("update");
    if (!voucher) throw new FileStateError("Beleg nicht gefunden.");
    const [latest] = await tx
      .select({ state: schema.legacyFileStates.state })
      .from(schema.legacyFileStates)
      .where(eq(schema.legacyFileStates.voucherId, voucherId))
      .orderBy(desc(schema.legacyFileStates.createdAt), desc(schema.legacyFileStates.id))
      .limit(1);
    if (latest?.state !== "bestaetigt_ohne_datei")
      throw new FileStateError("Nur eine Bestätigung „ohne Datei“ lässt sich zurücknehmen; dieser Beleg ist nicht bestätigt.");
    await tx.insert(schema.legacyFileStates).values({
      voucherId,
      importId: null,
      state: "bestaetigung_zurueckgenommen",
      message: `Bestätigung zurückgenommen: ${text}`,
      createdBy: actor,
    });
  });
}

/** Verlauf des Dateistands für die Belegansicht, älteste zuerst, mit Namen der Person */
export async function fileStateHistory(voucherId: string) {
  const rows = await db
    .select({
      state: schema.legacyFileStates.state,
      role: schema.legacyFileStates.role,
      sourceFileId: schema.legacyFileStates.sourceFileId,
      message: schema.legacyFileStates.message,
      createdAt: schema.legacyFileStates.createdAt,
      createdBy: schema.legacyFileStates.createdBy,
      importId: schema.legacyFileStates.importId,
      name: zugangName(schema.legacyFileStates.createdBy),
    })
    .from(schema.legacyFileStates)
    .leftJoin(schema.user, eq(schema.user.id, schema.legacyFileStates.createdBy))
    .where(eq(schema.legacyFileStates.voucherId, voucherId))
    .orderBy(schema.legacyFileStates.createdAt, schema.legacyFileStates.id);
  return rows.map(({ name, createdBy, ...row }) => ({ ...row, by: row.importId ? null : (name ?? createdBy) }));
}

/** Dateistand und nächste Aktion für die Belegansicht. */
export async function legacyVoucherFileState(
  voucher: {
    id: string;
    source: LegacySource;
    type: string;
    lexofficeId: string;
    ohneBeleg: boolean;
    rawGuid: string | null;
    rawDocumentPresent: boolean | null;
    replacedBy: string | null;
  },
  files: number,
  rawQuelle: string | null,
  hatXml: boolean,
) {
  const history = await fileStateHistory(voucher.id);
  const status = legacyFileStatus(history.at(-1)?.state ?? null, files, voucher.ohneBeleg);
  const origin = { source: voucher.source, guid: voucher.rawGuid, documentPresent: voucher.rawDocumentPresent };
  const canConfirmWithoutFile = (status === "ohne_datei_offen" || status === "ohne_beleg") && files === 0 && ohneDateiBestaetigbar({ ...voucher, ...origin });
  const canAttachOriginal = voucher.source === "papierkram" && (status === "abruf_fehlgeschlagen" || status === "anhang_fehlt");
  return {
    status,
    reloadIssue: status === "abruf_fehlgeschlagen" || status === "anhang_fehlt" ? takeoverFileIssue(status, voucher.source, rawQuelle) : null,
    label: voucher.source === "papierkram" && status === "anhang_fehlt" ? "Vollständigkeit der Originalanhänge ungeprüft" : FILE_STATUS_LABELS[status],
    history,
    canConfirmWithoutFile,
    canAttachOriginal,
    /** Das XML einer E-Rechnung aus Lexware Office lässt sich von Hand nachreichen (#4515) */
    canAttachXml: voucher.source === "lexoffice" && !voucher.replacedBy && !hatXml && !voucher.ohneBeleg && status !== "abruf_fehlgeschlagen",
    // Die Rückfrage beim Zurücknehmen unterscheidet am gespeicherten Merkmal die Buchung ohne Beleg von sevDesk (#1317).
    ohneBeleg: voucher.ohneBeleg,
    ohneBelegGrund: ohneBelegGrund(origin),
  };
}

/** Verlauf aller Belege eines Jahres für den Export */
export async function fileStatesForYear(year: number) {
  return db
    .select({
      voucherId: schema.legacyFileStates.voucherId,
      lexofficeId: schema.lexofficeVouchers.lexofficeId,
      number: schema.lexofficeVouchers.number,
      state: schema.legacyFileStates.state,
      role: schema.legacyFileStates.role,
      sourceFileId: schema.legacyFileStates.sourceFileId,
      message: schema.legacyFileStates.message,
      createdBy: schema.legacyFileStates.createdBy,
      importId: schema.legacyFileStates.importId,
      createdAt: schema.legacyFileStates.createdAt,
    })
    .from(schema.legacyFileStates)
    .innerJoin(schema.lexofficeVouchers, eq(schema.lexofficeVouchers.id, schema.legacyFileStates.voucherId))
    .where(between(schema.lexofficeVouchers.date, yearStart(year), yearEnd(year)))
    .orderBy(schema.lexofficeVouchers.date, schema.lexofficeVouchers.number, schema.legacyFileStates.createdAt, schema.legacyFileStates.id);
}
