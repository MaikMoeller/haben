import { networkErrorText } from "@haben/core";
import { z } from "zod";
import { backoff, parseRetryAfter, RETRY_STATUSES } from "../retry.ts";

/*
 * Lesende Abrufe bei Stripe, gemeinsam für die Umsätze (client.ts) und für Rechnungen und Gutschriften (documents-client.ts):
 * Schlüssel als Bearer, Wiederholung bei 429, 502, 503, 504 und Netzwerkfehlern, alle Seiten einer Liste und Dateien.
 * https://docs.stripe.com/api/pagination, https://docs.stripe.com/rate-limits
 */

export const STRIPE_DEFAULT_BASE_URL = "https://api.stripe.com";

/** Fehler beim Zugriff auf die Stripe-API */
export class StripeApiError extends Error {
  /** HTTP-Status; 0 bei Netzwerkfehlern */
  readonly status: number;
  readonly path: string;
  constructor(message: string, status: number, path: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "StripeApiError";
    this.status = status;
    this.path = path;
  }
}

export interface StripeClientOptions {
  /** Eingeschränkter API-Schlüssel (`rk_…`) nur mit Leserechten; ein geheimer Schlüssel (`sk_…`) geht auch */
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Für Tests injizierbar; Standard setTimeout */
  sleep?: (ms: number) => Promise<void>;
}

export interface StripeHttp {
  /** GET auf die API; die Antwort muss zum Schema passen */
  json<T>(path: string, schema: z.ZodType<T>): Promise<T>;
  /** Alle Einträge einer Liste; steht einer auf zwei Seiten, weil inzwischen ein neuer dazukam, zählt er einmal */
  list<T extends { id: string }>(path: string, query: URLSearchParams, item: z.ZodType<T>): Promise<T[]>;
  /** Datei unter einer Adresse, die Stripe an einem Objekt nennt, höchstens `maxBytes` groß */
  file(url: string, maxBytes: number): Promise<Uint8Array>;
}

const PAGE_SIZE = 100;
/** Schutz gegen eine Endlosschleife; bei 100 je Seite sind das eine Million Einträge */
const MAX_PAGES = 10_000;
/** Wiederholungen bei 429/502/503/504 und Netzwerkfehlern */
const MAX_RETRIES = 3;
/** Mehr liest Haben von einer Fehlerantwort nicht; Stripe nennt den Grund in wenigen hundert Zeichen */
const MAX_ERROR_BYTES = 64 * 1024;
/** Weiterleitungen bis zur Datei; von pay.stripe.com aus ist es eine */
const MAX_REDIRECTS = 3;
/** Dateispeicher von Stripe bei AWS S3, etwa stripe-upload-api.s3.us-west-1.amazonaws.com */
const STRIPE_S3_HOST = /^stripe-[a-z0-9-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/;

/** Meldung aus der Fehlerantwort {error: {message, type, code}}; null, wenn sie keine nennt */
function stripeMessage(body: string): string | null {
  try {
    const message = (JSON.parse(body) as { error?: { message?: unknown } }).error?.message;
    return typeof message === "string" && message ? message : null;
  } catch {
    return null;
  }
}

function errorText(status: number, body: string, apiKey: string): string {
  // Den Schlüssel vor dem Kürzen entfernen, sonst bliebe ein Stück an der Schnittstelle stehen
  const detail = stripeMessage(body)?.replaceAll(apiKey, "…") ?? body.replaceAll(apiKey, "…").slice(0, 300);
  const prefix = status === 401 || status === 403 ? "Zugriff abgelehnt" : status === 429 ? "Zu viele Abrufe" : `HTTP ${status}`;
  return detail ? `${prefix}: ${detail}` : prefix;
}

/** Nur https, bei Stripe selbst oder in seinem Dateispeicher: pay.stripe.com leitet zum PDF dorthin oder zu files.stripe.com weiter */
function isStripeUrl(url: string): boolean {
  const parsed = URL.parse(url);
  if (parsed?.protocol !== "https:") return false;
  return parsed.hostname === "stripe.com" || parsed.hostname.endsWith(".stripe.com") || STRIPE_S3_HOST.test(parsed.hostname);
}

/** Nur der Grund, nie die Antwort oder die Ursache: Beide können die Adresse der Datei enthalten, und die trägt ihr eigenes Geheimnis */
const fileError = (reason: string, status = 0) => new StripeApiError(`Stripe liefert die Datei nicht (${reason}).`, status, "Datei");

/** Inhalt der Antwort; null, wenn er größer ist als `maxBytes`, nach der Ankündigung oder sobald es sich beim Lesen zeigt */
async function readUpTo(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  // let: zählt beim Lesen mit, damit ein zu großer Inhalt nicht erst ganz geladen wird
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

/**
 * `apiVersion` setzt den Header `Stripe-Version`; ohne sie gilt die Version, die im Konto eingestellt ist. `minIntervalMs` ist
 * der Mindestabstand zwischen zwei Abrufen, gegen das Limit von 25 Abrufen je Sekunde und Endpunkt; ohne Angabe keiner.
 */
export function stripeHttp(options: StripeClientOptions, { apiVersion, minIntervalMs = 0 }: { apiVersion?: string; minIntervalMs?: number } = {}): StripeHttp {
  const apiKey = options.apiKey.trim();
  if (!apiKey) throw new Error("Stripe-API-Schlüssel fehlt");
  const baseUrl = (options.baseUrl ?? STRIPE_DEFAULT_BASE_URL).replace(/\/+$/, "");
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  /** Stand der Drossel; nur `throttle` ändert ihn */
  const gate = { turn: Promise.resolve(), lastStart: Number.NEGATIVE_INFINITY };

  /** Reiht die Abrufe hintereinander, mit mindestens `minIntervalMs` zwischen zwei Starts */
  function throttle(): Promise<void> {
    const turn = gate.turn.then(async () => {
      // Höchstens den Abstand, auch wenn die Uhr des Servers zurückspringt
      const wait = Math.min(gate.lastStart + minIntervalMs - now(), minIntervalMs);
      if (wait > 0) await sleep(wait);
      gate.lastStart = now();
    });
    gate.turn = turn.catch(() => undefined);
    return turn;
  }

  /** Ein Versuch: die Antwort, oder der Fehler mit der Wartezeit bis zum nächsten Versuch (null = keiner) */
  async function attemptRequest(url: string, init: RequestInit, path: string, attempt: number) {
    await throttle();
    const result = await doFetch(url, { method: "GET", ...init }).then(
      (response) => ({ response }),
      (cause: unknown) => ({ cause }),
    );
    if ("cause" in result) {
      const error = new StripeApiError(`Stripe nicht erreichbar: ${networkErrorText(result.cause)}`, 0, path, { cause: result.cause });
      return { error, retryAfterMs: backoff(attempt) };
    }
    const { response } = result;
    if (response.ok || (init.redirect === "manual" && response.status < 400)) return { response };
    // Stripe maskiert den Schlüssel in seinen Meldungen; ein Rumpf, der kein JSON ist, tut es nicht
    const body = await readUpTo(response, MAX_ERROR_BYTES).catch(() => null);
    const text = body ? new TextDecoder().decode(body) : "";
    const retryAfterMs = RETRY_STATUSES.has(response.status) ? (parseRetryAfter(response.headers.get("retry-after"), now()) ?? backoff(attempt)) : null;
    return { error: new StripeApiError(errorText(response.status, text, apiKey), response.status, path), retryAfterMs };
  }

  async function request(url: string, init: RequestInit, path: string): Promise<Response> {
    // let: zählt die Versuche; jeder beginnt erst nach dem vorigen
    for (let attempt = 0; ; attempt++) {
      const result = await attemptRequest(url, init, path, attempt);
      if (result.response) return result.response;
      if (result.retryAfterMs === null || attempt >= MAX_RETRIES) throw result.error;
      await sleep(result.retryAfterMs);
    }
  }

  async function json<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const headers = { authorization: `Bearer ${apiKey}`, accept: "application/json", ...(apiVersion ? { "stripe-version": apiVersion } : {}) };
    const response = await request(`${baseUrl}${path}`, { headers }, path);
    const body: unknown = await response.json().catch((cause: unknown) => {
      throw new StripeApiError("Antwort ist kein JSON", response.status, path, { cause });
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new StripeApiError(`Unerwartete Antwort von Stripe: ${parsed.error.issues[0]?.message ?? ""}`, response.status, path);
    return parsed.data;
  }

  async function list<T extends { id: string }>(path: string, query: URLSearchParams, item: z.ZodType<T>): Promise<T[]> {
    const pageSchema = z.looseObject({ data: z.array(item), has_more: z.boolean() });
    const found = new Map<string, T>();
    // let: Cursor; die nächste Seite beginnt nach dem letzten Eintrag der vorigen
    let last: T | undefined;
    // let: zählt die Seiten
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams([...query, ["limit", String(PAGE_SIZE)], ...(last ? [["starting_after", last.id]] : [])]);
      const result = await json(`${path}?${params}`, pageSchema);
      for (const entry of result.data) if (!found.has(entry.id)) found.set(entry.id, entry);
      last = result.data.at(-1);
      if (!result.has_more || !last) return [...found.values()];
    }
    throw new StripeApiError(`Zu viele Seiten beim Abruf von ${path}`, 0, path);
  }

  /**
   * Ohne den API-Schlüssel, die Adresse der Datei genügt. Weiterleitungen folgt Haben selbst und prüft jedes Ziel: Sonst
   * schickte eine fremde Antwort den Server an eine beliebige Adresse, auch in seinem eigenen Netz.
   */
  async function requestFile(url: string, redirects = 0): Promise<Response> {
    if (redirects > MAX_REDIRECTS) throw fileError("zu viele Weiterleitungen");
    if (!isStripeUrl(url)) throw new StripeApiError("Die Adresse der Datei gehört nicht zu Stripe.", 0, "Datei");
    const response = await request(url, { redirect: "manual" }, "Datei").catch((error: unknown) => {
      const status = error instanceof StripeApiError ? error.status : 0;
      throw fileError(status ? `HTTP ${status}` : "Netzwerkfehler", status);
    });
    if (response.ok) return response;
    await response.body?.cancel();
    return requestFile(URL.parse(response.headers.get("location") ?? "", url)?.href ?? "", redirects + 1);
  }

  async function file(url: string, maxBytes: number): Promise<Uint8Array> {
    const response = await requestFile(url);
    const content = await readUpTo(response, maxBytes).catch(() => {
      throw fileError("Netzwerkfehler");
    });
    if (!content) throw new StripeApiError(`Die Datei ist größer als ${Math.floor(maxBytes / 1024 / 1024)} MB.`, response.status, "Datei");
    return content;
  }

  return { json, list, file };
}
