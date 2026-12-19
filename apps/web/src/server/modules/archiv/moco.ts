import {
  createMocoClient,
  isMocoInvoiceImportable,
  mapMocoInvoice,
  mapMocoOffer,
  MocoApiError,
  type MocoClient,
  type MocoClientOptions,
  mocoDomain,
  type MocoInvoicePayment,
} from "@haben/import";
import { eq } from "drizzle-orm";
import { decrypt, encrypt } from "../../crypto.ts";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { env } from "../../env.ts";
import { isUniqueViolation, UserError } from "../../errors.ts";
import { storeLegacyOrder, storeLegacyVoucher } from "./legacy-store.ts";
import { importMocoCompanies } from "./moco-kunden.ts";
import { importMocoRecurring } from "./moco-vorlagen.ts";
import { fallbackName, progressMessage } from "./umzug-gemeinsam.ts";
import { finish, importControllersFor, latestImportFor, refreshImportRuns, progressSaver } from "./umzug-lauf.ts";

/*
 * Umzug aus MOCO (docs/moco.md). Gleicher Ablauf und dieselben Archivtabellen wie bei FastBill (Spalte source = "moco"),
 * damit Abgleich, offene Posten, Altbelege und Jahresexport alle Quellen gleich behandeln:
 *
 * 1. Firmen und Ansprechpartner als Kontakte (moco-kunden.ts)
 * 2. alle Zahlungen (/invoices/payments), je Rechnung gesammelt: eine Liste statt einer Anfrage je Rechnung
 * 3. Rechnungen ohne Entwürfe, je mit PDF; Stornos sind eigene Rechnungen mit negativem Betrag
 * 4. Angebote mit PDF als Auftragsdokumente
 * 5. wiederkehrende Zusatzleistungen als pausierte wiederkehrende Rechnungen (moco-vorlagen.ts)
 *
 * MOCO erlaubt im Standardtarif 120 Anfragen in 2 Minuten; der Client hält eine Sekunde Abstand. Ein neuer Abruf
 * überspringt, was schon im Archiv liegt.
 */

export class MocoError extends UserError {}

const running = importControllersFor("moco");

/** Letzter Abruf aus MOCO; ein hängengebliebener Lauf (Server neu gestartet) wird als abgebrochen markiert. */
export const latestMocoImport = () => latestImportFor("moco");

/** Für Tests austauschbar: baut den API-Client */
let clientFactory = (options: MocoClientOptions) => createMocoClient({ baseUrl: env().MOCO_API_URL || undefined, ...options });

export function setMocoClientFactory(factory: (options: MocoClientOptions) => MocoClient) {
  clientFactory = factory;
}

// ------------------------------------------------------------ Zugang

export async function mocoConnectionStatus() {
  const [row] = await db
    .select({ domain: schema.mocoConnection.domain, createdAt: schema.mocoConnection.createdAt })
    .from(schema.mocoConnection)
    .where(eq(schema.mocoConnection.id, 1));
  return row ?? null;
}

/** Prüft Subdomain und Schlüssel mit GET /session und speichert den Schlüssel verschlüsselt. */
export async function saveMocoKey(actor: string, input: { domain: string; apiKey: string }): Promise<{ domain: string }> {
  const domain = mocoDomain(input.domain);
  const apiKey = input.apiKey.trim();
  if (!domain) throw new MocoError("Die Subdomain fehlt oder ist ungültig, etwa „firma“ für firma.mocoapp.com.", { felder: ["domain"] });
  if (apiKey.length < 20) throw new MocoError("Der API-Schlüssel ist zu kurz.", { felder: ["apiKey"] });
  try {
    await clientFactory({ domain, apiKey }).session();
  } catch (error) {
    throw new MocoError(`MOCO lehnt die Anmeldung ab: ${progressMessage(error)}`);
  }
  await withActor(actor, async (tx) => {
    await tx.delete(schema.mocoConnection).where(eq(schema.mocoConnection.id, 1));
    await tx.insert(schema.mocoConnection).values({ id: 1, domain, ciphertext: encrypt(Buffer.from(apiKey, "utf8")) });
  });
  return { domain };
}

export async function removeMocoKey(actor: string) {
  await withActor(actor, (tx) => tx.delete(schema.mocoConnection).where(eq(schema.mocoConnection.id, 1)));
}

async function mocoCredentials(): Promise<{ domain: string; apiKey: string } | null> {
  const [row] = await db.select().from(schema.mocoConnection).where(eq(schema.mocoConnection.id, 1));
  return row ? { domain: row.domain, apiKey: decrypt(row.ciphertext).toString("utf8") } : null;
}

/** Längste Wartezeit in einer Anfrage (offene Zeiten): Mindestabstand und kurze Wiederholungen ja, langes Bremsen nein */
const MAX_WAIT_MS = 30_000;

/** Abruf in der Anfrage statt im Hintergrund; nicht während eines laufenden Abrufs, damit beide nicht gegen die Grenze laufen */
export async function withMocoRequest<T>(what: string, run: (client: MocoClient) => Promise<T>): Promise<T> {
  const login = await mocoCredentials();
  if (!login) throw new MocoError("Zuerst im Umzug aus MOCO Subdomain und API-Schlüssel hinterlegen.");
  if ((await latestMocoImport())?.status === "laeuft") throw new MocoError(`Gerade läuft ein Abruf aus MOCO. Hol die ${what}, wenn er fertig ist.`);
  const sleep = (ms: number) =>
    ms > MAX_WAIT_MS
      ? Promise.reject(new MocoError(`MOCO bremst gerade die Anfragen. Hol die ${what} in ${Math.ceil(ms / 60_000)} Minuten.`))
      : new Promise<void>((resolve) => setTimeout(resolve, ms));
  try {
    return await run(clientFactory({ ...login, sleep }));
  } catch (error) {
    if (error instanceof MocoApiError) throw new MocoError(`MOCO: ${error.message}`, { cause: error });
    throw error;
  }
}

// ------------------------------------------------------------ Abruf

/** Startet den Abruf im Hintergrund und gibt die ID des Laufs zurück; den Fortschritt liefert latestMocoImport(). */
export async function startMocoImport(actor: string, options: { wait?: boolean } = {}): Promise<string> {
  const login = await mocoCredentials();
  if (!login) throw new MocoError("Zuerst Subdomain und API-Schlüssel hinterlegen.");
  await refreshImportRuns();
  const progress: LexofficeImportProgress = { phase: "kontakte", contacts: 0, contactsLinked: 0, listed: 0, imported: 0, skipped: 0, files: 0, failed: [] };
  const [row] = await withActor(actor, (tx) =>
    tx.insert(schema.lexofficeImports).values({ source: "moco", progress }).returning({ id: schema.lexofficeImports.id }),
  ).catch((error: unknown) => {
    // Der eindeutige Index lässt nur einen laufenden Abruf zu, gleich aus welcher Quelle
    if (isUniqueViolation(error, "lexoffice_imports_one_running")) throw new MocoError("Ein Abruf läuft bereits.");
    throw error;
  });
  const id = row!.id;
  const controller = new AbortController();
  running.set(id, controller);
  const client = clientFactory({ ...login, signal: controller.signal });
  const job = runImport(actor, id, client, progress, controller.signal)
    .then(() => finish(id, progress, "fertig", null))
    .catch((error: unknown) =>
      finish(id, progress, controller.signal.aborted ? "abgebrochen" : "fehler", controller.signal.aborted ? "Abgebrochen." : progressMessage(error)),
    )
    // Scheitert auch das Speichern des Abschlusses, darf das keine unbehandelte Ablehnung werden
    .catch((error: unknown) => console.error("MOCO-Abruf: Abschluss nicht gespeichert", error))
    .finally(() => running.delete(id));
  if (options.wait) await job;
  return id;
}

export function cancelMocoImport(id: string): boolean {
  const controller = running.get(id);
  if (!controller) return false;
  controller.abort();
  return true;
}

/** Schlüssel ungültig oder abgebrochen: weitermachen ist sinnlos. Andere Fehler betreffen nur den einen Beleg. */
function stopsRun(error: unknown, signal: AbortSignal): boolean {
  if (error instanceof MocoApiError && (error.status === 401 || error.status === 403)) return true;
  return signal.aborted || (error instanceof Error && error.name === "AbortError");
}

async function runImport(actor: string, importId: string, client: MocoClient, progress: LexofficeImportProgress, signal: AbortSignal) {
  const save = progressSaver(db, importId, progress);

  await importMocoCompanies(actor, client, progress, save);
  signal.throwIfAborted();

  progress.phase = "liste";
  await save(true);
  const paymentsByInvoice = new Map<string, MocoInvoicePayment[]>();
  for await (const p of client.invoicePayments()) {
    const invoiceId = p.invoice?.id == null ? "" : String(p.invoice.id);
    if (invoiceId) paymentsByInvoice.set(invoiceId, [...(paymentsByInvoice.get(invoiceId) ?? []), p]);
  }
  const invoices = [];
  for await (const raw of client.invoices()) {
    if (!isMocoInvoiceImportable(raw)) continue;
    invoices.push(raw);
    progress.listed = invoices.length;
    await save();
  }

  progress.phase = "belege";
  await save(true);
  const done = new Set(
    (await db.select({ id: schema.lexofficeVouchers.lexofficeId }).from(schema.lexofficeVouchers).where(eq(schema.lexofficeVouchers.source, "moco"))).map(
      (r) => r.id,
    ),
  );
  for (const raw of invoices) {
    signal.throwIfAborted();
    const externalId = `moco/invoice/${String(raw.id)}`;
    if (done.has(externalId)) {
      progress.skipped += 1;
      continue;
    }
    try {
      if (await importInvoice(actor, importId, client, raw, paymentsByInvoice.get(String(raw.id)) ?? [], progress)) progress.imported += 1;
      else progress.skipped += 1;
    } catch (error) {
      if (stopsRun(error, signal)) throw error;
      progress.failed.push({ lexofficeId: externalId, number: raw.identifier ?? "", message: progressMessage(error) });
    }
    await save();
  }
  await save(true);
  await importMocoOffers(actor, importId, client, progress, signal);
  await save(true);
  // Ein Schlüssel ohne Rechte an Projekten (403) hält nur diesen Schritt auf: alles davor ist schon übernommen
  await importMocoRecurring(actor, importId, client, progress, (error) => signal.aborted || (error instanceof Error && error.name === "AbortError"));
  await save(true);
}

/** Archiviert eine Rechnung samt PDF; false, wenn ein gleichzeitiger Lauf sie schon übernommen hat */
async function importInvoice(
  actor: string,
  importId: string,
  client: MocoClient,
  raw: Parameters<typeof mapMocoInvoice>[0],
  payments: MocoInvoicePayment[],
  progress: LexofficeImportProgress,
): Promise<boolean> {
  const { voucher, payment } = mapMocoInvoice(raw, payments);
  const pdf = await client.invoicePdf(String(raw.id));
  return withActor(actor, async (tx) => {
    const [contact] = voucher.contactLexofficeId
      ? await tx.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.mocoId, voucher.contactLexofficeId))
      : [];
    const {
      lexofficeId,
      type,
      direction,
      number,
      date,
      dueDate,
      serviceFrom,
      serviceTo,
      status,
      contactName,
      currency,
      net,
      tax,
      gross,
      taxes,
      categories,
      remark,
    } = voucher;
    const row = await storeLegacyVoucher(
      tx,
      {
        ...{ lexofficeId, type, direction, number, date, dueDate, serviceFrom, serviceTo, status, contactName, currency, net, tax, gross, taxes, remark },
        categories: categories.map((c) => ({ ...c, name: c.categoryId })),
        source: "moco",
        importId,
        contactId: contact?.id ?? null,
        payment,
        // Die Zahlungen stehen mit in der Archivkopie, sie kamen aus einer eigenen Liste
        raw: { ...raw, payments },
      },
      [{ role: "pdf", sourceFileId: null, filename: pdf.filename ?? fallbackName(voucher, "pdf", pdf.bytes), mimeType: pdf.mimeType, bytes: pdf.bytes }],
    );
    if (!row) return false;
    progress.files += row.files;
    return true;
  });
}

/** Angebote samt PDF als Auftragsdokumente; ein fehlendes PDF hält das Angebot nicht auf, es lässt sich von Hand nachreichen */
async function importMocoOffers(actor: string, importId: string, client: MocoClient, progress: LexofficeImportProgress, signal: AbortSignal) {
  const result = { imported: 0, known: 0, withoutPdf: 0 };
  progress.mocoOffers = result;
  const known = new Set(
    (
      await db.select({ id: schema.legacyOrderDocuments.externalId }).from(schema.legacyOrderDocuments).where(eq(schema.legacyOrderDocuments.source, "moco"))
    ).map((r) => r.id),
  );
  for await (const raw of client.offers()) {
    signal.throwIfAborted();
    const mapped = mapMocoOffer(raw);
    if (!mapped) {
      progress.failed.push({ lexofficeId: `moco/offer/${String(raw.id)}`, number: raw.identifier ?? "", message: "Angebot ohne Datum nicht übernommen." });
      continue;
    }
    if (known.has(mapped.externalId)) {
      result.known += 1;
      continue;
    }
    try {
      const pdf = await client.offerPdf(String(raw.id)).catch((error: unknown) => {
        if (stopsRun(error, signal)) throw error;
        return null;
      });
      const isPdf = pdf && pdf.bytes.byteLength > 0 && Buffer.from(pdf.bytes.subarray(0, 5)).equals(Buffer.from("%PDF-"));
      const stored = await withActor(actor, async (tx) => {
        const [contact] = mapped.companyId
          ? await tx.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.mocoId, mapped.companyId))
          : [];
        const { companyId: _, ...document } = mapped;
        return storeLegacyOrder(
          tx,
          { ...document, source: "moco", importId, contactId: contact?.id ?? null },
          isPdf ? [{ role: "pdf", sourceFileId: null, filename: pdf.filename ?? `${mapped.number}.pdf`, mimeType: pdf.mimeType, bytes: pdf.bytes }] : [],
        );
      });
      if (!stored) result.known += 1;
      else {
        result.imported += 1;
        if (stored.files === 0) result.withoutPdf += 1;
      }
    } catch (error) {
      if (stopsRun(error, signal)) throw error;
      progress.failed.push({ lexofficeId: mapped.externalId, number: mapped.number, message: `Angebot nicht übernommen: ${progressMessage(error)}` });
    }
  }
}
