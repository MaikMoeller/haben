import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { deductedRefs, hasDeliveryNoteLines, InvoiceError, openAbschlaege, type DraftInput, type InvoiceLine } from "../rechnungen/index.ts";
import { fail, type ApiResult } from "./http.ts";

/*
 * Abschlags- und Schlussrechnung an Entwürfen der REST-API (#3873). Welche Abschläge abziehbar sind und wie viel, prüft und
 * rechnet das Modul beim Schreiben wie für den Editor. Hier steht, was der Editor durch Vorschlagen und Ausblenden löst.
 */

type Body = Record<string, unknown>;

const problemAt = (path: string, message: string) => fail("unprocessable", message, { issues: [{ path, message }] });

/** Zod nimmt UUIDs auch in Großbuchstaben an, Postgres liefert sie klein; Abschlag und Kunde werden als Text verglichen */
export function withLowerCaseIds(body: Body): Body {
  const lower = (value: unknown) => (typeof value === "string" ? value.toLowerCase() : value);
  return {
    ...body,
    ...("contactId" in body ? { contactId: lower(body.contactId) } : {}),
    ...(Array.isArray(body.deducts) ? { deducts: body.deducts.map(lower) } : {}),
  };
}

/** Genannte Abschläge zieht nur eine Schlussrechnung ab; sonst gingen sie still verloren */
export function deductsWithoutSchluss(input: { variant: string | null; deducts: string[] }): ApiResult | null {
  if (input.variant === "schluss" || input.deducts.length === 0) return null;
  return problemAt("deducts", "Abschlagsrechnungen lassen sich nur bei einer Schlussrechnung abziehen (variant: schluss).");
}

/**
 * Ein Programm liest die Positionen samt Abzügen und schickt sie zurück: Neben denen von Haben wäre der Abschlag doppelt
 * abgezogen. Erkannt an der Nummer, die jede Abzugszeile nennt, gleich in welcher Sprache
 */
export async function returnedDeduction({ lines, deducts = [] }: Pick<DraftInput, "lines" | "deducts">, stored: InvoiceLine[] = []): Promise<ApiResult | null> {
  const refs = await deductedRefs([...stored, ...deducts.map((deductionOf) => ({ deductionOf }))]);
  const index = lines.findIndex((line) => line.unitPrice < 0 && refs.some(({ number }) => number && line.description.includes(number)));
  if (index < 0) return null;
  return problemAt(`lines.${index}`, `Position ${index + 1} ist der Abzug einer Abschlagsrechnung. Den setzt Haben selbst; nenne in lines nur die Leistung.`);
}

/** Schlussrechnung ohne `deducts`: Der Editor schlägt die offenen Abschläge vor, das Programm muss sie nennen */
export async function missingDeducts(contactId: string | null): Promise<ApiResult | null> {
  const open = contactId ? (await openAbschlaege()).filter((abschlag) => abschlag.contactId === contactId) : [];
  if (open.length === 0) return null;
  const list = open.map((abschlag) => `${abschlag.number} (ID ${abschlag.id})`).join(", ");
  return problemAt(
    "deducts",
    `Der Kunde hat offene Abschlagsrechnungen. Nenne in deducts die IDs, die abgezogen werden, oder [], um noch keine abzuziehen: ${list}.`,
  );
}

/** Speichert; lehnt das Modul ein Feld ab, etwa weil sich seit dem Lesen etwas geändert hat, wird daraus 422 mit dem Feld */
export async function withFieldIssues<T>(work: () => Promise<T>): Promise<{ data: T } | { failure: ApiResult }> {
  try {
    return { data: await work() };
  } catch (error) {
    if (!(error instanceof InvoiceError) || error.felder.length === 0) throw error;
    return { failure: fail("unprocessable", error.message, { issues: error.felder.map((path) => ({ path, message: error.message })) }) };
  }
}

/**
 * Rechnungsaustausch für eine Rechnung aus Lieferscheinen oder zu einer Auftragsbestätigung (#3546): Der Ersatz muss den Bezug
 * wieder nennen, sonst wäre die Leistung noch einmal abrechenbar. Die API kennt ihn nicht, also nur in Haben.
 */
export async function replacedWithReference(replacesInvoiceId: string | null | undefined): Promise<ApiResult | null> {
  if (!replacesInvoiceId) return null;
  const conflict = (what: string) => fail("conflict", `Eine Rechnung ${what} ersetzt du in Haben mit „Ersatzrechnung erstellen“.`);
  if (await hasDeliveryNoteLines(db, replacesInvoiceId)) return conflict("aus Lieferscheinen");
  const { id, orderConfirmationId } = schema.invoices;
  const [original] = await db.select({ orderConfirmationId }).from(schema.invoices).where(eq(id, replacesInvoiceId));
  return original?.orderConfirmationId ? conflict("zur Auftragsbestätigung") : null;
}
