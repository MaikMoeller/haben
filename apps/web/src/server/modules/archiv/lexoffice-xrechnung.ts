import { readEInvoice } from "@haben/dokumente";
import { LexofficeApiError, type LexofficeSource } from "@haben/import";
import { and, eq, isNotNull, ne, notLike, or, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { UserError } from "../../errors.ts";
import { MAX_DOCUMENT_SIZE } from "../../grenzen.ts";
import { loadFile, sniff } from "../../storage.ts";
import { gueltigeFassung } from "../auswertungen/index.ts";
import { recordFileState } from "./dateistand.ts";
import { attachVoucherFiles } from "./legacy-store.ts";
import { IST_XRECHNUNG, nochOffen, offeneDateien, type VermerkteDatei } from "./lexoffice-offene-dateien.ts";
import { progressMessage, storableText } from "./umzug-gemeinsam.ts";

/*
 * XML verschickter XRechnungen aus Lexware Office (#4515). Das PDF dazu ist laut Lexware „solely a preview“ und „not a valid
 * e-invoice“ (developers.lexware.io, Invoices, Download an Invoice File). Die Public API liefert das XML; das Skript für die
 * Web-Oberfläche lädt es nicht, weil die Adresse dafür nicht bekannt ist. Fehlt es, nennt Haben das am Beleg.
 */

/** Das XML einer verschickten Rechnung trägt die Rolle „xml“, das einer empfangenen ist ein Anhang */
const IST_XML = sql`(${schema.lexofficeVoucherFiles.role} = 'xml' or ${schema.lexofficeVoucherFiles.mimeType} like '%xml')`;

/** Empfangene E-Rechnung laut Belegansicht der Web-Oberfläche; das Skript sichert ihr XML nur, wenn Lexware Office es herausgibt */
const EMPFANGENE_E_RECHNUNG = sql<boolean>`(${schema.lexofficeVouchers.raw}#>>'{web,capsa,consideredEInvoice}' = 'true'
  or ${schema.lexofficeVouchers.raw}#>>'{web,details,consideredEInvoice}' = 'true')`;

const xmlVon = (tx: Tx | typeof db, voucherId: string) =>
  tx
    .select({ id: schema.lexofficeVoucherFiles.id })
    .from(schema.lexofficeVoucherFiles)
    .where(and(eq(schema.lexofficeVoucherFiles.voucherId, voucherId), IST_XML))
    .limit(1);

/** Steckt das XML in einer der archivierten Dateien (ZUGFeRD)? */
async function eingebettet(voucherId: string): Promise<boolean> {
  const f = schema.lexofficeVoucherFiles;
  const files = await db.select({ filename: f.filename, mimeType: f.mimeType, sha256: f.sha256 }).from(f).where(eq(f.voucherId, voucherId));
  for (const { sha256, ...file } of files) {
    const bytes = await loadFile(sha256);
    if (await readEInvoice({ ...file, bytes }).catch(() => null)) return true;
  }
  return false;
}

/**
 * Reiht Änderungen am Beleg über die Sperre der Hash-Kette auf, die jedes Schreiben ohnehin nimmt. Eine Zeilensperre davor
 * verklemmte sich mit einem Abruf, der die Kette hält und per Fremdschlüssel auf den Beleg wartet.
 */
async function sperreArchiv(tx: Tx): Promise<void> {
  await tx.execute(sql`select haben_lock_audit_chain()`);
}

/**
 * Vermerkt am Ende eines Laufs jede E-Rechnung ohne XML, auch früher übernommene. Für den Beleg zählt sein jüngster Stand: Fehlt
 * noch eine andere Datei, bleibt es dabei; ist sie da, vermerkt der nächste Lauf das XML, sonst stünde der Beleg als vollständig da.
 */
export async function vermerkeFehlendeXrechnungen(actor: string, importId: string, progress: LexofficeImportProgress): Promise<void> {
  const v = schema.lexofficeVouchers;
  const rows = await db
    .select({ id: v.id, lexofficeId: v.lexofficeId, number: v.number, xrechnung: IST_XRECHNUNG })
    .from(v)
    .where(
      and(
        eq(v.source, "lexoffice"),
        gueltigeFassung("lexoffice_vouchers"),
        or(IST_XRECHNUNG, EMPFANGENE_E_RECHNUNG),
        sql`not exists (select 1 from lexoffice_voucher_files f where f.voucher_id = ${v.id} and (f.role = 'xml' or f.mime_type like '%xml'))`,
        sql`coalesce((select s.state from legacy_file_states s where s.voucher_id = ${v.id} order by s.created_at desc, s.id desc limit 1), '')
          not in ('anhang_fehlt', 'abruf_fehlgeschlagen')`,
      ),
    );
  for (const { id, lexofficeId, number, xrechnung } of rows) {
    try {
      if (!xrechnung && (await eingebettet(id))) continue;
    } catch {
      // Ob das XML im PDF steckt, bleibt offen; die übrigen Belege und der Lauf gehen weiter
      progress.failed.push({ lexofficeId, number, message: "Eine archivierte Datei dieses Belegs lässt sich nicht lesen; ob sein XML fehlt, ist ungeprüft." });
      continue;
    }
    const message = xrechnung ? "XRechnung ohne XML übernommen; das PDF ist nur eine Ansicht." : "E-Rechnung ohne XML übernommen.";
    await withActor(actor, async (tx) => {
      // Gesperrt wie beim Nachreichen von Hand: Kam das XML inzwischen, fehlt nichts mehr
      await sperreArchiv(tx);
      if ((await xmlVon(tx, id)).length > 0) return;
      await recordFileState(tx, id, { state: "anhang_fehlt", role: "xml", sourceFileId: null, message }, { actor, importId });
    });
  }
}

/**
 * Eine gebuchte Fassung bringt nur die Dateien ihrer Quelle mit (#4516). Das von Hand nachgereichte XML der abgelösten ungeprüften
 * Fassung ginge dabei verloren; es gilt wie beim Nachreichen nur bei gleicher Nummer. `mitAnhang` nimmt auch das XML aus der API mit.
 * Gibt die Zahl der übernommenen Dateien zurück.
 */
export async function uebernimmXml(tx: Tx, altId: string, neuId: string, mitAnhang: boolean): Promise<number> {
  if ((await xmlVon(tx, neuId)).length > 0) return 0;
  const { lexofficeVouchers: v, lexofficeVoucherFiles: f } = schema;
  const nummer = (id: string) => sql`(select trim(${v.number}) from ${v} where ${v.id} = ${id})`;
  const files = await tx
    .select({ role: f.role, lexofficeFileId: f.lexofficeFileId, filename: f.filename, mimeType: f.mimeType, sha256: f.sha256, size: f.size })
    .from(f)
    .where(
      and(eq(f.voucherId, altId), IST_XML, or(and(eq(f.role, "xml"), sql`${nummer(altId)} = ${nummer(neuId)}`), mitAnhang ? eq(f.role, "anhang") : undefined)),
    );
  if (files.length === 0) return 0;
  // Dieselbe Datei kann schon da sein, nur nicht als XML gekennzeichnet
  const neu = files.map((file) => ({ ...file, voucherId: neuId }));
  return (await tx.insert(f).values(neu).onConflictDoNothing().returning({ id: f.id })).length;
}

/**
 * Der jüngste Stand gilt für den ganzen Beleg: Fehlt neben der nachgeladenen noch eine Datei, wird sie mit späterem Zeitpunkt erneut
 * vermerkt. Sonst stünde der Beleg als vollständig da und ließe sich übernehmen (#1624).
 */
async function haltOffen(tx: Tx, voucherId: string, offen: VermerkteDatei[], by: { actor: string; importId: string }): Promise<void> {
  for (const { role, fileId, state, message } of offen)
    await tx.insert(schema.legacyFileStates).values({
      voucherId,
      importId: by.importId,
      createdBy: by.actor,
      state,
      role,
      sourceFileId: fileId,
      message,
      createdAt: sql`clock_timestamp()`,
    });
}

/** Kennung in Lexware Office eines schon bekannten Belegs und wie der Lauf ihn gezählt hat */
export type Gezaehlt = Map<string, "vorhanden" | "nachgeladen">;

/**
 * Frühere Abrufe haben von empfangenen XRechnungen nur die PDF-Ansicht geholt. Fragt zu jeder dieser PDF-Dateien einmal nach
 * dem XML; die Quelle nennt eins nur, wenn es das Original ist. Kam überall eine Antwort, fragen weitere Läufe nicht mehr.
 * `gezaehlt` nennt, wie dieser Lauf die schon bekannten Belege gezählt hat, damit keiner doppelt zählt.
 */
export async function ladeFruehereXml(
  actor: string,
  importId: string,
  client: LexofficeSource,
  progress: LexofficeImportProgress,
  signal: AbortSignal,
  gezaehlt: Gezaehlt,
) {
  if (!client.fileXml) return;
  const { lexofficeImports: lauf, lexofficeVouchers: v, lexofficeVoucherFiles: f } = schema;
  const gefragt = sql`${lauf.progress}->>'xmlGefragt' = 'true'`;
  if ((await db.select({ id: lauf.id }).from(lauf).where(gefragt).limit(1)).length > 0) return;
  const rows = await db
    .select({ voucherId: v.id, lexofficeId: v.lexofficeId, number: v.number, fileId: f.lexofficeFileId })
    .from(f)
    .innerJoin(v, eq(v.id, f.voucherId))
    .where(
      and(
        eq(v.source, "lexoffice"),
        gueltigeFassung("lexoffice_vouchers"),
        ne(v.importId, importId),
        eq(f.role, "anhang"),
        eq(f.mimeType, "application/pdf"),
        isNotNull(f.lexofficeFileId),
        // Pfade aus der Sicherung kennt die API nicht
        notLike(f.lexofficeFileId, "dateien/%"),
        sql`coalesce(${v.raw}->>'quelle', '') <> 'lexware-web'`,
        sql`not exists (select 1 from lexoffice_voucher_files x where x.voucher_id = ${v.id}
          and (x.role = 'xml' or (x.mime_type like '%xml' and x.lexoffice_file_id = ${f.lexofficeFileId})))`,
      ),
    );
  const fehlerVorher = progress.failed.length;
  for (const { voucherId, lexofficeId, number, fileId } of rows) {
    signal.throwIfAborted();
    try {
      const xml = await client.fileXml(fileId!);
      if (!xml) continue;
      const filename = storableText(xml.filename) ?? `${number || lexofficeId}.xml`;
      await withActor(actor, async (tx) => {
        progress.files += await attachVoucherFiles(tx, voucherId, [
          { role: "anhang", sourceFileId: fileId, filename, mimeType: storableText(xml.mimeType), bytes: xml.bytes },
        ]);
        const bisher = gezaehlt.get(lexofficeId);
        if (bisher !== "nachgeladen") {
          progress.nachgeladen = (progress.nachgeladen ?? 0) + 1;
          if (bisher === "vorhanden") progress.skipped -= 1;
          gezaehlt.set(lexofficeId, "nachgeladen");
        }
        const offen = ((await offeneDateien(tx)).get(lexofficeId) ?? []).filter(await nochOffen(tx, voucherId));
        const message = "XML der E-Rechnung bei einem späteren Import nachgeladen.";
        await recordFileState(tx, voucherId, { state: "nachgeladen", role: "anhang", sourceFileId: fileId, message }, { actor, importId });
        await haltOffen(tx, voucherId, offen, { actor, importId });
      });
    } catch (error) {
      // Ein ungültiger Schlüssel gilt für den ganzen Lauf, ein Netzfehler (Status 0) nur für diese Datei
      if (signal.aborted || (error instanceof LexofficeApiError && [401, 403].includes(error.status))) throw error;
      progress.failed.push({ lexofficeId, number, message: `Ob es zu diesem Beleg ein XML gibt, ließ sich nicht abfragen: ${progressMessage(error)}` });
    }
  }
  progress.xmlGefragt = progress.failed.length === fehlerVorher;
}

/**
 * Reicht das XML einer E-Rechnung nach und schließt damit den Dateistand. Auch ohne Vermerk: Ob die Web-Oberfläche jede XRechnung
 * kennzeichnet, ist nicht belegt.
 */
export async function attachLexofficeXml(actor: string, voucherId: string, upload: { filename: string; bytes: Uint8Array }): Promise<void> {
  if (upload.bytes.byteLength > MAX_DOCUMENT_SIZE || sniff(upload.bytes)?.kind !== "xml") throw new UserError("Wähle das XML der E-Rechnung.");
  const read = await readEInvoice({ ...upload, mimeType: "application/xml" }).catch(() => null);
  if (!read) throw new UserError("Das XML ist keine lesbare E-Rechnung.");
  const v = schema.lexofficeVouchers;
  await withActor(actor, async (tx) => {
    await sperreArchiv(tx);
    const [voucher] = await tx
      .select({
        lexofficeId: v.lexofficeId,
        number: v.number,
        ohneBeleg: sql<boolean>`coalesce(${v.raw}->>'ohneBeleg', '') = 'true'`,
        gueltig: gueltigeFassung("lexoffice_vouchers"),
      })
      .from(v)
      .where(and(eq(v.id, voucherId), eq(v.source, "lexoffice")));
    if (!voucher) throw new UserError("Beleg nicht gefunden.");
    if (!voucher.gueltig) throw new UserError("Diese ungeprüfte Fassung ist abgelöst. Reiche das XML an der gebuchten Fassung nach.");
    if (voucher.ohneBeleg) throw new UserError("Diese Buchung hat in Lexware Office keinen Beleg.");
    if ((await xmlVon(tx, voucherId)).length > 0) throw new UserError("Zu diesem Beleg liegt schon ein XML im Archiv.");
    const offen = ((await offeneDateien(tx)).get(voucher.lexofficeId) ?? []).filter(await nochOffen(tx, voucherId));
    // Der jüngste Stand gilt für den ganzen Beleg: Neben einer weiteren offenen Datei stünde er sonst als vollständig da
    if (offen.some((datei) => datei.role !== "xml"))
      throw new UserError("Zu diesem Beleg fehlt noch eine andere Datei. Hole sie zuerst mit einem neuen Import nach.");
    if (read.invoice.number.trim() !== voucher.number.trim())
      throw new UserError(`Das XML gehört zu Rechnung ${read.invoice.number}, nicht zu ${voucher.number}.`);
    await attachVoucherFiles(tx, voucherId, [{ role: "xml", sourceFileId: null, filename: upload.filename, mimeType: "application/xml", bytes: upload.bytes }]);
    await recordFileState(
      tx,
      voucherId,
      { state: "nachgeladen", role: "xml", sourceFileId: null, message: "XML der E-Rechnung von Hand nachgereicht." },
      { actor, importId: null },
    );
  });
}
