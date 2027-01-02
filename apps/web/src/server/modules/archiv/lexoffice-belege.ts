import {
  LexofficeApiError,
  mapPayments,
  mapSalesDocument,
  mapVoucher,
  type LegacyVoucher,
  type LexFile,
  type LexofficeSource,
  type LexVoucherListItem,
} from "@haben/import";
import { eq, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { recordFileState } from "./dateistand.ts";
import { attachVoucherFiles, storeLegacyVoucher } from "./legacy-store.ts";
import type { OffeneDatei } from "./lexoffice-offene-dateien.ts";
import { uebernimmXml } from "./lexoffice-xrechnung.ts";
import { fallbackName, LexofficeError, progressMessage, storableText } from "./umzug-gemeinsam.ts";

export const SALES_TYPES = ["invoice", "creditnote", "downpaymentinvoice"] as const;
type SalesType = (typeof SALES_TYPES)[number];

export function isSalesType(type: string): type is SalesType {
  return (SALES_TYPES as readonly string[]).includes(type);
}

type DateiEintrag = { role: "pdf" | "xml" | "anhang"; lexofficeFileId: string | null; file: LexFile };
/** Eintrag der Belegliste, soweit der Lauf ihn braucht */
export type ListedVoucher = { id: string; type: string; number: string; contactName: string };
export const listedVoucher = (item: LexVoucherListItem & { voucherType: string }): ListedVoucher => ({
  id: item.id,
  type: item.voucherType,
  number: item.voucherNumber ?? "",
  contactName: item.contactName ?? "",
});

/** Eine Datei und wie sie zu laden ist; `vorschau` lädt die PDF-Ansicht, wenn das Original ein XML ist (#4515) */
type Anfrage = {
  role: "pdf" | "xml" | "anhang";
  fileId: string | null;
  laden: () => Promise<LexFile | null>;
  vorschau?: () => Promise<LexFile | null>;
};

const anhang = (client: LexofficeSource, fileId: string): Anfrage => ({
  role: "anhang",
  fileId,
  laden: () => client.file(fileId),
  vorschau: () => client.filePreview(fileId),
});

/** Der Beleg, wie die Quelle ihn heute nennt, ohne Zeichen, die Postgres ablehnt */
async function ladeBeleg(client: LexofficeSource, item: { id: string; type: string }): Promise<{ raw: Record<string, unknown>; voucher: LegacyVoucher }> {
  if (isSalesType(item.type)) {
    const raw = storableText(await client.salesDocument(item.type, item.id));
    return { raw, voucher: mapSalesDocument(item.type, raw, item.id) };
  }
  const raw = storableText(await client.voucher(item.id));
  return { raw, voucher: mapVoucher(raw, item.id) };
}

/** Eine Datei von heute gehört nur an den archivierten Stand, wenn der Beleg noch derselbe ist; Dateien lassen sich nicht wieder lösen */
async function istUnveraendert(client: LexofficeSource, item: { id: string; type: string }, voucherId: string): Promise<boolean> {
  const { voucher } = await ladeBeleg(client, item);
  const v = schema.lexofficeVouchers;
  const [stored] = await db
    .select({ number: v.number, date: v.date, currency: v.currency, gross: v.gross, tax: v.tax, type: v.type })
    .from(v)
    .where(eq(v.id, voucherId));
  const fields = ["number", "date", "currency", "gross", "type"] as const;
  // Die Sicherung nennt je Position keine Steuer, Haben rechnet sie aus: einige Cent Abstand zur API sind Rundung
  return stored !== undefined && fields.every((field) => stored[field] === voucher[field]) && Math.abs(stored.tax - voucher.tax) <= 5;
}

/** Ungültiger Schlüssel und Abbruch gelten für den ganzen Lauf; den Abbruch meldet der Client mit Status 0 */
const giltFuerDenLauf = (error: unknown) =>
  (error instanceof LexofficeApiError && [0, 401, 403].includes(error.status)) || (error instanceof Error && error.name === "AbortError");

/** XML eines Buchhaltungsbelegs, dessen frühere Sicherung keins enthielt (#4515); ein anderer Anhang, der nicht kommt, hält die Suche nicht auf */
async function xmlEinesBelegs(client: LexofficeSource, id: string): Promise<LexFile | null> {
  const fehler: unknown[] = [];
  for (const fileId of (await client.voucher(id)).files ?? []) {
    try {
      const file = await client.file(fileId);
      if (file.mimeType.includes("xml")) return file;
    } catch (error) {
      if (giltFuerDenLauf(error)) throw error;
      fehler.push(error);
    }
  }
  if (fehler.length > 0) throw fehler[0];
  return null;
}

/** Holt die offenen Dateien eines früheren Belegs nach; true, wenn mindestens eine ankam */
export async function nachladenDateien(
  actor: string,
  importId: string,
  client: LexofficeSource,
  item: { id: string; type: string },
  offen: OffeneDatei[],
  progress: LexofficeImportProgress,
): Promise<boolean> {
  // Das PDF und ein XML der Rechnung hängen nicht an einer Kennung; sie kommen über den Beleg selbst
  const salesType = isSalesType(item.type) ? item.type : null;
  const anfragen: Anfrage[] = [];
  for (const eintrag of offen) {
    if (eintrag.role === "anhang") {
      if (eintrag.fileId !== null) anfragen.push(anhang(client, eintrag.fileId));
      continue;
    }
    if (salesType === null) {
      if (eintrag.role === "xml") anfragen.push({ role: "xml", fileId: null, laden: () => xmlEinesBelegs(client, item.id) });
      continue;
    }
    const role = eintrag.role;
    anfragen.push({
      role,
      fileId: null,
      laden: () => (role === "pdf" ? client.salesDocumentPdf(salesType, item.id) : client.salesDocumentXml(salesType, item.id)),
    });
  }
  if (anfragen.length === 0) return false;
  const files: DateiEintrag[] = [];
  const weiterhin: FehlendeDatei[] = [];
  const ohneAnhang: ("pdf" | "xml" | "anhang")[] = [];
  await ladeDateien(files, weiterhin, anfragen, ohneAnhang);
  // Neu zu vermerken: ein erstmals genannter Anhang, der nicht kommt, und ein vermerktes XML, das es nicht gibt
  const istVermerkt = (role: OffeneDatei["role"], fileId: string | null) => offen.some((o) => o.vermerkt && o.role === role && o.fileId === fileId);
  const neu = weiterhin.filter((w) => !istVermerkt(w.role, w.fileId));
  // Eine XRechnung hat ein XML, eine empfangene E-Rechnung mit diesem Vermerk auch; nennt die Quelle keins, fehlt es weiter (#4515)
  const xrechnung = offen.some((eintrag) => "xrechnung" in eintrag && eintrag.xrechnung);
  const keinXml = ohneAnhang.length > 0 && salesType !== null && istVermerkt("xml", null) && !xrechnung;
  // Ohne PDF hat die Quelle nie eine Datei der Rechnung genannt: Der Fehler gilt nur für diesen Lauf, der nächste fragt wieder
  const ohnePdf = offen.some((o) => o.role === "pdf" && !o.vermerkt) && !files.some((entry) => entry.role === "pdf");
  const nurDieserLauf = ohnePdf ? weiterhin[0] : undefined;
  // Bei einer XRechnung ist das XML das Original und wird trotzdem gespeichert (#4515)
  if (nurDieserLauf && !(xrechnung && files.length > 0)) throw new LexofficeError(nurDieserLauf.message);
  if (files.length === 0 && !keinXml && neu.length === 0) return false;
  // Ein XML und seine PDF-Ansicht teilen sich die Kennung: Fehlt eine davon weiter, ist die Datei nicht erledigt (#4515)
  const erledigt = files.filter((entry) => !weiterhin.some((datei) => datei.role === entry.role && datei.fileId === entry.lexofficeFileId));
  const voucherId = offen[0]!.voucherId;
  const number = offen[0]!.number || item.id;
  if (files.length > 0 && !(await istUnveraendert(client, item, voucherId))) {
    // Dem Beleg fehlt nichts, was zu nennen wäre
    if (offen.every((o) => o.nachfrage === "ansicht")) return false;
    throw new LexofficeError("Seit der Archivierung in Lexware Office geändert. Datei nach Prüfung von Hand nachreichen.");
  }
  const angehaengt = await withActor(actor, async (tx) => {
    const count = await attachVoucherFiles(
      tx,
      voucherId,
      files.map((entry) => ({
        role: entry.role,
        sourceFileId: entry.lexofficeFileId,
        filename: storableText(entry.file.filename) ?? fallbackName({ number, lexofficeId: item.id }, entry.role, entry.file.bytes),
        mimeType: storableText(entry.file.mimeType),
        bytes: entry.file.bytes,
      })),
    );
    // Ein Stand je Datei mit Rolle und Kennung: er löst genau diese Datei und trägt den Zeitpunkt für „(nachgeladen)“ (#1624)
    for (const entry of erledigt)
      await recordFileState(
        tx,
        voucherId,
        { state: "nachgeladen", role: entry.role, sourceFileId: entry.lexofficeFileId, message: "Datei bei einem späteren Import nachgeladen." },
        { actor, importId },
      );
    // Die Quelle nennt ohne Fehler kein XML: nichts mehr offen, auch wenn nichts ankam. Sonst bliebe die Rechnung für
    // immer gesperrt, weil jeder weitere Lauf dasselbe „kein XML“ hört (#1624)
    if (keinXml)
      await recordFileState(
        tx,
        voucherId,
        { state: "kein_anhang", role: "xml", sourceFileId: null, message: "Die Quelle nennt keine E-Rechnung." },
        { actor, importId },
      );
    return count;
  });
  progress.files += angehaengt;
  // Was weiterhin fehlt, wird danach in einem eigenen Schritt vermerkt: mit dem jüngeren Zeitstempel bleibt der Beleg
  // offen, auch wenn eine der Dateien ankam (#1624)
  if (nurDieserLauf) throw new LexofficeError(nurDieserLauf.message);
  const nachfrage = (w: FehlendeDatei) => offen.find((o) => o.role === w.role && o.fileId === w.fileId)?.nachfrage;
  // Kam statt der ganzen Datei jetzt ein neues XML ohne seine Ansicht, fehlt die Ansicht neu (#4515)
  const ansichtFehltNeu = (w: FehlendeDatei) =>
    angehaengt > 0 && nachfrage(w) === "datei" && files.some((entry) => entry.role === w.role && entry.lexofficeFileId === w.fileId);
  // Ohne neuen Stand gelten die früheren Vermerke weiter; sonst käme mit jedem Lauf einer dazu (#4515)
  const zuVermerken =
    erledigt.length > 0 || keinXml ? weiterhin.filter((w) => nachfrage(w) !== "ansicht") : weiterhin.filter((w) => neu.includes(w) || ansichtFehltNeu(w));
  if (zuVermerken.length > 0) await withActor(actor, (tx) => vermerkeFehlendeDateien(tx, voucherId, zuVermerken, { client, actor, importId }));
  return erledigt.length > 0 || angehaengt > 0;
}
/** Eine Datei, die der Beleg führt und die nicht kommt; sie wird am Beleg vermerkt, nicht als Grund, ihn wegzulassen (#1504) */
type FehlendeDatei = { role: "pdf" | "xml" | "anhang"; fileId: string | null; message: string };

/**
 * Holt die Dateien eines Belegs einzeln. Was nicht kommt, landet in `missing`; nur ein ungültiger Schlüssel und ein
 * Abbruch gelten für den ganzen Lauf und werden weitergereicht. Antwortet die Quelle für das XML der E-Rechnung ohne
 * Fehler „gibt es nicht“, landet die Rolle in `ohneAnhang`: das ist eine Auskunft und keine Lücke (#1624).
 */
async function ladeDateien(
  files: DateiEintrag[],
  missing: FehlendeDatei[],
  anfragen: readonly Anfrage[],
  ohneAnhang: ("pdf" | "xml" | "anhang")[] = [],
): Promise<void> {
  for (const { role, fileId, laden, vorschau } of anfragen) {
    try {
      const file = await laden();
      if (file) files.push({ role, lexofficeFileId: fileId, file });
      const ansicht = file?.mimeType.includes("xml") ? await vorschau?.() : null;
      if (ansicht) files.push({ role, lexofficeFileId: fileId, file: ansicht });
      // Eine Rechnung ohne E-Rechnung (406): nichts, was ein weiterer Abruf je nachholen könnte
      if (!file && role === "xml") ohneAnhang.push(role);
    } catch (error) {
      if (giltFuerDenLauf(error)) throw error;
      missing.push({ role, fileId, message: progressMessage(error) });
    }
  }
}

/**
 * Der Beleg steht, die Datei fehlt: offener Punkt am Beleg statt stillem Verlust. Fehlt die Hauptdatei (PDF bzw. der
 * Anhang eines Buchhaltungsbelegs), nennt die Quelle sie und sie kommt nicht — genau der Stand „Abruf fehlgeschlagen“.
 * Fehlt dagegen das XML einer E-Rechnung neben dem PDF, ist das Original unvollständig, aber der Beleg ist da: derselbe
 * Stand wie bei sevDesk, `anhang_fehlt` mit Rolle `xml` (#345). Bestätigen lässt sich keiner davon, „ohne Beleg“ trägt
 * der Beleg nicht (#1318, #1504).
 */
async function vermerkeFehlendeDateien(
  tx: Tx,
  voucherId: string,
  missing: FehlendeDatei[],
  { client, ...by }: { client: LexofficeSource; actor: string; importId: string },
): Promise<void> {
  // Nur die Sicherung aus der Web-Oberfläche hat einen eigenen Stand; nach einem Abruf über die API gibt es keine (#3437)
  const fehlt = client.standVom ? "fehlt in der Sicherung oder kam nicht" : "kam beim Abruf nicht";
  for (const entry of missing) {
    const xml = entry.role === "xml";
    await recordFileState(
      tx,
      voucherId,
      {
        state: xml ? "anhang_fehlt" : "abruf_fehlgeschlagen",
        role: entry.role,
        sourceFileId: entry.fileId,
        message: `${xml ? "XML der E-Rechnung" : "Datei"} ${fehlt}: ${entry.message}`.slice(0, 500),
      },
      by,
    );
  }
}

/** Sperrt einen Beleg gegen eine gleichzeitige Übernahme; ist er schon als Rechnung oder Beleg übernommen, ändert sich nichts mehr */
export async function sperreUngebuchte(tx: Tx, voucherId: string): Promise<void> {
  // Dieselbe Sperre, die auch die Übernahme als Erstes nimmt (stapelOpeningCovering)
  await tx.execute(sql`select haben_lock_audit_chain()`);
  const [taken] = await tx.execute(sql`select 1 from invoices where lexoffice_voucher_id = ${voucherId}
    union all select 1 from documents where lexoffice_voucher_id = ${voucherId} limit 1`);
  if (taken) throw new LexofficeError("In Lexware Office geändert, aber gerade in Haben übernommen. In Haben bleibt er unverändert, bitte prüfen.");
}

export async function importVoucher(
  actor: string,
  importId: string,
  client: LexofficeSource,
  item: ListedVoucher,
  categories: Map<string, string>,
  progress: LexofficeImportProgress,
  /** Bisher ungeprüfte Fassung, die dieser Abruf ablöst (#4516) */
  replacesId: string | null = null,
): Promise<boolean> {
  const { raw, voucher } = await ladeBeleg(client, item);
  const files: DateiEintrag[] = [];
  const missing: FehlendeDatei[] = [];
  if (isSalesType(item.type)) {
    // Als eigene Konstante, sonst verliert TypeScript die Verengung in den Pfeilfunktionen der Helfer
    const type = item.type;
    await ladeDateien(files, missing, [
      { role: "pdf", fileId: null, laden: () => client.salesDocumentPdf(type, item.id) },
      { role: "xml", fileId: null, laden: () => client.salesDocumentXml(type, item.id) },
    ]);
  } else {
    await ladeDateien(
      files,
      missing,
      voucher.fileIds.map((fileId) => anhang(client, fileId)),
    );
  }
  const payments = storableText(await client.payments(item.id));

  return withActor(actor, async (tx) => {
    if (replacesId) await sperreUngebuchte(tx, replacesId);
    const [contact] = voucher.contactLexofficeId
      ? await tx
          .select({ id: schema.contacts.id, name: schema.contacts.name })
          .from(schema.contacts)
          .where(eq(schema.contacts.lexofficeId, voucher.contactLexofficeId))
      : [];
    const row = await storeLegacyVoucher(
      tx,
      {
        lexofficeId: voucher.lexofficeId,
        importId,
        replacesId,
        type: voucher.type,
        direction: voucher.direction,
        number: voucher.number,
        date: voucher.date,
        dueDate: voucher.dueDate,
        serviceFrom: voucher.serviceFrom,
        serviceTo: voucher.serviceTo,
        status: voucher.status,
        contactId: contact?.id ?? null,
        // /vouchers nennt den Namen laut API-Doku nur beim Sammelkontakt, sonst gilt der verknüpfte Kontakt (#4520)
        contactName: voucher.contactName || (contact?.name ?? item.contactName),
        currency: voucher.currency,
        net: voucher.net,
        tax: voucher.tax,
        gross: voucher.gross,
        taxes: voucher.taxes,
        categories: voucher.categories.map((c) => ({ ...c, name: storableText(categories.get(c.categoryId) ?? "") })),
        payment: payments ? mapPayments(payments) : null,
        remark: voucher.remark,
        raw,
      },
      files.map((entry) => ({
        role: entry.role,
        sourceFileId: entry.lexofficeFileId,
        filename: storableText(entry.file.filename) ?? fallbackName(voucher, entry.role, entry.file.bytes),
        mimeType: storableText(entry.file.mimeType),
        bytes: entry.file.bytes,
      })),
    );
    if (!row) return false;
    progress.files += row.files;
    // Die API nennt alle Anhänge selbst. Fehlt einer Sicherung eine Datei, holt die API sie nur nach, solange ihre Kennung hier fehlt
    const mitAnhang = client.standVom !== undefined && missing.length === 0;
    if (replacesId) progress.files += await uebernimmXml(tx, replacesId, row.id, mitAnhang);
    await vermerkeFehlendeDateien(tx, row.id, missing, { client, actor, importId });
    return true;
  });
}
