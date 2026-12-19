import type { z } from "zod";
import { parseContentDispositionFilename } from "../dateiname.ts";
import { backoff, parseRetryAfter, RETRY_STATUSES } from "../retry.ts";
import {
  type MocoActivity,
  type MocoCompany,
  type MocoProject,
  type MocoRecurringExpense,
  mocoActivitySchema,
  mocoProjectSchema,
  mocoRecurringExpenseSchema,
  type MocoFile,
  type MocoInvoice,
  type MocoInvoicePayment,
  type MocoOffer,
  type MocoPerson,
  type MocoSession,
  mocoCompanySchema,
  mocoInvoicePaymentSchema,
  mocoInvoiceSchema,
  mocoOfferSchema,
  mocoPersonSchema,
  mocoSessionSchema,
} from "./types.ts";

/*
 * Lesender Client für die MOCO-REST-API v1 (https://everii-group.github.io/mocoapp-api-docs/).
 *
 * - Adresse https://<subdomain>.mocoapp.com/api/v1, Anmeldung mit „Authorization: Token token=<Schlüssel>“.
 * - Listen kommen seitenweise zu 100 Einträgen; weiter geht es, solange der Header Link ein rel="next" nennt.
 * - Grenze laut Doku „120 requests per 2 minutes“ (Standardtarif), darüber 429. Der Client hält deshalb eine Sekunde
 *   Abstand zwischen zwei Anfragen und wartet bei 429 mit wachsendem Abstand.
 *
 * Die zurückgegebenen Objekte sind das vollständige JSON der API und lassen sich so archivieren.
 */

/** Schutz gegen eine Endlosschleife, falls die API immer ein rel="next" liefert */
const MAX_PAGES = 10_000;
const IDS_PER_REQUEST = 100;

export class MocoApiError extends Error {
  /** HTTP-Status; 0 bei Netzwerkfehler oder Abbruch */
  readonly status: number;
  readonly path: string;
  constructor(message: string, status: number, path: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MocoApiError";
    this.status = status;
    this.path = path;
  }
}

export interface MocoClientOptions {
  /** Subdomain des Kontos, etwa „firma“ für firma.mocoapp.com */
  domain: string;
  apiKey: string;
  /** Statt https://<domain>.mocoapp.com/api/v1, nur zum Testen */
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Mindestabstand zwischen zwei Anfragen (Standard 1000 ms, die Grenze des Standardtarifs) */
  minIntervalMs?: number;
  /** Wiederholungen bei 429/502/503/504 und Netzwerkfehlern (Standard 6) */
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
}

export interface MocoClient {
  session(): Promise<MocoSession>;
  /** Alle Firmen, mit ids nur die genannten (globaler Filter ids) */
  companies(ids?: readonly string[]): AsyncGenerator<MocoCompany>;
  people(): AsyncGenerator<MocoPerson>;
  /** Alle Rechnungen in jedem Status; „disregarded“ liefert MOCO ohne include_disregarded nicht */
  invoices(): AsyncGenerator<MocoInvoice>;
  invoicePayments(): AsyncGenerator<MocoInvoicePayment>;
  offers(): AsyncGenerator<MocoOffer>;
  /** Abrechenbare Zeiten, die MOCO noch nicht abgerechnet hat */
  openActivities(): AsyncGenerator<MocoActivity>;
  /** Nur die genannten Projekte (globaler Filter ids), auch archivierte */
  projects(ids: readonly string[]): AsyncGenerator<MocoProject>;
  /** Wiederkehrende Zusatzleistungen aller Projekte */
  recurringExpenses(): AsyncGenerator<MocoRecurringExpense>;
  invoicePdf(id: string): Promise<MocoFile>;
  offerPdf(id: string): Promise<MocoFile>;
}

async function pdfFile(res: Response): Promise<MocoFile> {
  const disposition = res.headers.get("content-disposition");
  return {
    bytes: new Uint8Array(await res.arrayBuffer()),
    mimeType: (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase() || "application/pdf",
    filename: disposition ? parseContentDispositionFilename(disposition) : null,
  };
}

/** Subdomain aus der Eingabe: „firma“, „firma.mocoapp.com“ oder die ganze Adresse */
export function mocoDomain(input: string): string | null {
  const host = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]!
    .replace(/\.mocoapp\.com$/, "");
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host) ? host : null;
}

export function createMocoClient(options: MocoClientOptions): MocoClient {
  const apiKey = options.apiKey.trim();
  const domain = mocoDomain(options.domain);
  if (!apiKey) throw new Error("API-Schlüssel fehlt");
  if (!domain && !options.baseUrl) throw new Error("Subdomain fehlt oder ist ungültig");
  const baseUrl = (options.baseUrl ?? `https://${domain}.mocoapp.com/api/v1`).replace(/\/+$/, "");
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  const minIntervalMs = options.minIntervalMs ?? 1000;
  const maxRetries = options.maxRetries ?? 6;
  const signal = options.signal;
  const sleep = options.sleep ?? ((ms: number) => abortableSleep(ms, signal));
  const now = options.now ?? Date.now;
  let gate: Promise<void> = Promise.resolve();
  let lastStart: number | null = null;

  const checkAborted = (path: string) => {
    if (signal?.aborted) throw new MocoApiError("Abruf abgebrochen", 0, path, { cause: signal.reason });
  };

  /** Serialisiert die Anfragen mit mindestens minIntervalMs Abstand */
  const throttle = (): Promise<void> => {
    const next = gate.then(async () => {
      if (lastStart !== null) {
        const wait = lastStart + minIntervalMs - now();
        if (wait > 0) await sleep(wait);
      }
      lastStart = now();
    });
    gate = next.catch(() => undefined);
    return next;
  };

  async function request(path: string, accept: string): Promise<Response> {
    const url = path.startsWith("http") ? path : baseUrl + path;
    for (let attempt = 0; ; attempt++) {
      checkAborted(path);
      await throttle();
      checkAborted(path);
      let res: Response;
      try {
        res = await fetchFn(url, { method: "GET", headers: { Authorization: `Token token=${apiKey}`, Accept: accept }, signal });
      } catch (cause) {
        if (signal?.aborted || isAbortError(cause)) throw new MocoApiError("Abruf abgebrochen", 0, path, { cause });
        if (attempt < maxRetries) {
          await sleep(backoff(attempt));
          continue;
        }
        throw new MocoApiError(`Netzwerkfehler bei GET ${path}: ${cause instanceof Error ? cause.message : String(cause)}`, 0, path, { cause });
      }
      if (res.ok) return res;
      const body = await res.text().catch(() => "");
      if (RETRY_STATUSES.has(res.status) && attempt < maxRetries) {
        // MOCO nennt bei 429 keine Wartezeit (Doku); dann wachsender Abstand bis 60 s
        await sleep(parseRetryAfter(res.headers.get("retry-after"), now()) ?? backoff(attempt + 3));
        continue;
      }
      throw new MocoApiError(errorMessage(res.status, path, body), res.status, path);
    }
  }

  async function* pages<S extends z.ZodType>(path: string, item: S): AsyncGenerator<z.infer<S>> {
    let next: string | null = path;
    for (let page = 0; next && page < MAX_PAGES; page++) {
      const res = await request(next, "application/json");
      const data: unknown = await res.json().catch((cause: unknown) => {
        throw new MocoApiError(`Antwort von GET ${path} ist kein gültiges JSON`, res.status, path, { cause });
      });
      if (!Array.isArray(data)) throw new MocoApiError(`Unerwartete Antwort von GET ${path}: keine Liste`, res.status, path);
      for (const entry of data) {
        const parsed = item.safeParse(entry);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          throw new MocoApiError(`Unerwartete Antwort von GET ${path}: ${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`.trim(), res.status, path);
        }
        yield parsed.data;
      }
      next = nextLink(res.headers.get("link"));
      // Der Schlüssel geht mit jeder Anfrage mit: einem Link auf eine andere Adresse nie folgen
      if (next?.startsWith("http") && new URL(next).origin !== new URL(baseUrl).origin)
        throw new MocoApiError(`MOCO nennt für die nächste Seite von ${path} eine andere Adresse, Abbruch`, res.status, path);
    }
    if (next) throw new MocoApiError(`Zu viele Seiten bei ${path}, Abbruch`, 0, path);
  }

  // Höchstens 100 Kennungen je Anfrage, damit die Adresse kurz bleibt; ohne Kennung keine Anfrage (leeres ids= hieße alle)
  async function* byIds<S extends z.ZodType>(path: string, ids: readonly string[], item: S): AsyncGenerator<z.infer<S>> {
    for (const start of Array.from({ length: Math.ceil(ids.length / IDS_PER_REQUEST) }, (_, i) => i * IDS_PER_REQUEST))
      yield* pages(
        `${path}&ids=${ids
          .slice(start, start + IDS_PER_REQUEST)
          .map(encodeURIComponent)
          .join(",")}`,
        item,
      );
  }

  const pdf = async (path: string) => pdfFile(await request(path, "application/pdf"));

  return {
    async session() {
      const res = await request("/session", "application/json");
      const parsed = mocoSessionSchema.safeParse(await res.json().catch(() => null));
      if (!parsed.success) throw new MocoApiError("Unerwartete Antwort von GET /session", res.status, "/session");
      return parsed.data;
    },
    companies: (ids) =>
      ids ? byIds("/companies?include_archived=true", ids, mocoCompanySchema) : pages("/companies?include_archived=true", mocoCompanySchema),
    people: () => pages("/contacts/people", mocoPersonSchema),
    invoices: () => pages("/invoices", mocoInvoiceSchema),
    invoicePayments: () => pages("/invoices/payments", mocoInvoicePaymentSchema),
    offers: () => pages("/offers", mocoOfferSchema),
    openActivities: () => pages("/activities?billable=true&billed=false", mocoActivitySchema),
    projects: (ids) => byIds("/projects?include_archived=true", ids, mocoProjectSchema),
    recurringExpenses: () => pages("/recurring_expenses", mocoRecurringExpenseSchema),
    invoicePdf: (id) => pdf(`/invoices/${encodeURIComponent(id)}.pdf`),
    offerPdf: (id) => pdf(`/offers/${encodeURIComponent(id)}.pdf`),
  };
}

/** Adresse aus Link: <…?page=2>; rel="next" */
export function nextLink(header: string | null): string | null {
  for (const part of header?.split(",") ?? []) {
    const m = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(part);
    if (m) return m[1]!;
  }
  return null;
}

function errorMessage(status: number, path: string, body: string): string {
  if (status === 401) return "MOCO lehnt den API-Schlüssel ab (401). Prüfe Schlüssel und Subdomain.";
  if (status === 403)
    return `MOCO verweigert den Zugriff auf ${path} (403). Der Schlüssel braucht Leserechte für Rechnungen, Angebote, Kontakte, Projekte und Zeiten.`;
  if (status === 404) return `MOCO kennt ${path} nicht (404). Prüfe die Subdomain.`;
  const message = (() => {
    try {
      const parsed = JSON.parse(body) as { message?: unknown };
      return typeof parsed.message === "string" ? parsed.message : "";
    } catch {
      return "";
    }
  })();
  return `MOCO antwortet auf GET ${path} mit ${status}${message ? `: ${message}` : ""}`;
}

function isAbortError(e: unknown): boolean {
  return e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError");
}

function abortableSleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
