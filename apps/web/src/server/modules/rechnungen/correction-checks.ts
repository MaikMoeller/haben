import { belegartWorte, cancellationProblem, correctionBalance, formatEuro, KORREKTUR_MIT_KAUTION, type TaxBreakdown, type TaxShare } from "@haben/core";
import { and, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { formatDate } from "../../../lib/format.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { cancelledIds } from "./cancelled-invoices.ts";
import { today } from "../../today.ts";
import { deductedElsewhere } from "./advance-deductions.ts";
import { correctionBasis, invoiceTotalsById } from "./invoice-taxes.ts";
import { listInvoices, type Invoice, type InvoiceLine } from "./invoices.ts";
import { korrekturAusGesamtstand } from "./korrektur-gesamtstand.ts";
import { invoiceEntgeltWrittenOff } from "./zahlungsstand.ts";

/* Was gegen Storno oder Korrektur einer Rechnung spricht; geprüft beim Anlegen und beim Festschreiben */

/**
 * Storno und Korrektur nennen den Käufer der ursprünglichen Rechnung (beleg-kaeufer.ts), also gehören sie auch zu ihrem
 * Kunden: Sonst stünde der Beleg bei einem Kunden und ginge an dessen Adresse, der darauf nicht genannt ist.
 */
export const gehoertZumKunden = (original: Pick<Invoice, "contactId">, contactId: string | null) =>
  original.contactId === null || original.contactId === contactId;

/** Was gegen Storno oder Korrektur (`of`) einer Rechnung spricht; null = in Ordnung */
export async function originalProblem(original: Invoice, q: Db | Tx = db, of?: Invoice): Promise<string | null> {
  if (of && !gehoertZumKunden(original, of.contactId)) return "Der Entwurf nennt einen anderen Kunden als die ursprüngliche Rechnung";
  if (original.lexofficeVoucherId) {
    const [source] = await q
      .select({ source: schema.lexofficeVouchers.source })
      .from(schema.lexofficeVouchers)
      .where(eq(schema.lexofficeVouchers.id, original.lexofficeVoucherId));
    if (source?.source === "import")
      return "Diese Rechnung wurde mit fremden Originalbuchungen übernommen. Eine Korrektur muss zuerst mit diesen abgestimmt werden.";
  }
  const [storno] = await q
    .select({ id: schema.invoices.id })
    .from(schema.invoices)
    .where(and(eq(schema.invoices.id, original.id), sql`${schema.invoices.id} in (${cancelledIds})`))
    .limit(1);
  const deductedIn = (await deductedElsewhere([original.id], null, q)).get(original.id) ?? null;
  // Das Storno einer Korrektur entsteht nur zusammen mit dem Storno ihrer Rechnung (cancelInvoice)
  const kinds = of?.kind === "storno" ? (["rechnung", "korrektur"] as const) : (["rechnung"] as const);
  return cancellationProblem(original, { cancelled: Boolean(storno), deductedIn }, kinds);
}

/**
 * Mehrere Korrekturen zusammen mindern eine Rechnung höchstens bis auf 0. Gerechnet wird das Netto in der Währung der
 * Rechnung. Bei Schlussrechnungen zählt auch das Brutto: Nach einem Abschlag kann ein Satz schon auf 0 stehen,
 * obwohl ein anderer noch Entgelt enthält. Eine Minderung zum höheren Satz kann dann allein brutto zu hoch sein.
 *
 * Ist ein Teil als Skonto oder Forderungsausfall ausgebucht, mindern sie höchstens bis auf diesen Teil (#2121): Die
 * Ausbuchung hat Entgelt und Umsatzsteuer dafür schon gemindert (§ 17 Abs. 1 und Abs. 2 Nr. 1 UStG), eine Korrektur
 * minderte dasselbe Entgelt ein zweites Mal und stünde als Guthaben offen, für das kein Geld geflossen ist. Verglichen
 * wird brutto in Euro je Steuersatz, den die Korrektur mindert, mit den Anteilen der Ausbuchung, und über alle Sätze
 * mit dem ausgebuchten Betrag. Eine Kursdifferenz mindert kein Entgelt und zählt nicht.
 */
export async function reductionProblem(
  invoice: Invoice,
  original: Invoice,
  q: Db | Tx = db,
  neueZeilen?: InvoiceLine[],
  /** Die Übernahme aus dem Fremdsystem verrechnet eine aufhebende Korrektur selbst (#4612) */
  wirdVerrechnet = false,
): Promise<string | null> {
  if (invoice.kind !== "korrektur") return null;
  if ((await invoiceTotalsById([original.id], q)).get(original.id)!.kaution) return KORREKTUR_MIT_KAUTION;
  const rest = await gesamtstand(invoice, q, neueZeilen);
  const { wort } = belegartWorte(original.documentType);
  if (rest.netto < 0) return `Die Korrekturen mindern die ${wort} unter 0`;
  if (original.variant === "schluss" && rest.problem) return rest.problem;
  // Heute und an jedem Tag ab dem Datum der Korrektur, an dem sich der Stand ändert, je mit Korrekturen und Ausbuchungen
  // bis zu diesem Tag: Eine später aufgehobene Ausbuchung zählt in dem Zeitraum, für den die Korrektur die Umsatzsteuer
  // mindert (Soll: Monat der Korrektur), und eine rückdatierte Korrektur auch an den Tagen späterer Korrekturen. Heute
  // zuerst: Nur dann rät die Meldung, die Ausbuchung aufzuheben; geht es nur an einem früheren Tag nicht, nennt sie den
  // Tag. Seither aufgehoben ist sie nur, wenn heute weniger ausgebucht ist; sonst liegt es an einer späteren Korrektur,
  // etwa einer, die einen Satz erhöht
  const ausgebuchtHeute = await invoiceEntgeltWrittenOff(original.id, q);
  const heute = ausbuchungProblem(rest, ausgebuchtHeute, wort);
  if (heute) return heute;
  for (const tag of await stichtage(invoice, original, q)) {
    const ausgebucht = await invoiceEntgeltWrittenOff(original.id, q, tag);
    const problem = ausbuchungProblem(await gesamtstandAm(invoice, original, rest, tag, q), ausgebucht, wort, {
      tag,
      aufgehoben: ausgebucht.amount > ausgebuchtHeute.amount,
    });
    if (problem) return problem;
  }
  return rest.netto === 0 && !wirdVerrechnet ? aufgehobenProblem(original, q) : null;
}

/**
 * Deckel für Ausbuchungen, brutto in Euro: je Satz, den die Korrektur mindert, mindestens die Anteile der Ausbuchungen
 * (ein Satz ohne Anteil bis 0), dazu über alle Sätze mindestens der ausgebuchte Betrag. Brutto, nicht Netto und Steuer
 * einzeln: Der Anteil der Ausbuchung rundet seine Steuer aus dem Brutto, der Gesamtstand aus dem Netto (#2079); einzeln
 * verglichen sperrte der Rundungscent die Erstattung genau des gezahlten Betrags. Ein unberührter Satz bleibt, wie er
 * ist, auch wenn er bei einer Schlussrechnung nach dem Abzug der Abschläge schon unter seinem Anteil liegt.
 */
function ausbuchungProblem(
  rest: Gesamtstand,
  ausgebucht: { amount: number; shares: TaxShare[] },
  wort: string,
  frueher?: { tag: string; aufgehoben: boolean },
): string | null {
  if (ausgebucht.amount <= 0) return null;
  const unterAnteil = [...rest.mindert].some((rate) => {
    const stand = rest.jeSatz.get(rate) ?? { base: 0, tax: 0 };
    const anteil = ausgebucht.shares.find((a) => a.rate === rate) ?? { base: 0, tax: 0 };
    return stand.base + stand.tax < anteil.base + anteil.tax;
  });
  const brutto = [...rest.jeSatz.values()].reduce((sum, stand) => sum + stand.base + stand.tax, 0);
  if (!unterAnteil && brutto >= ausgebucht.amount) return null;
  if (frueher) {
    const datum = frueher.aufgehoben ? "auf den Tag der Aufhebung oder später" : "später";
    return `Am ${formatDate(frueher.tag)} waren ${formatEuro(ausgebucht.amount)} als Skonto oder Forderungsausfall ausgebucht; ab ihrem Datum dürfen die Korrekturen die ${wort} an keinem Tag brutto unter den damals ausgebuchten Teil mindern, insgesamt und je Steuersatz. Datiere die Korrektur sonst ${datum}`;
  }
  return `${formatEuro(ausgebucht.amount)} sind als Skonto oder Forderungsausfall ausgebucht; die Korrekturen dürfen die ${wort} brutto höchstens bis auf den ausgebuchten Teil mindern, insgesamt und je Steuersatz. Hebe sonst zuerst die Ausbuchung auf, ein Skonto zu einer Zahlung im Bankabgleich mit deren Zuordnung, zu einer Bareinnahme mit deren Storno im Kassenbuch`;
}

/**
 * Eine Korrektur, die eine noch unbezahlte Rechnung genau aufhebt, ist ein Storno (#877, #2037). Das wird schon beim
 * Festschreiben abgewiesen, weil der Beleg danach versiegelt ist und nur noch ein Storno der Rechnung hilft.
 *
 * Aufgehoben ist die Rechnung, wenn das Netto von Rechnung und allen Korrekturen in der Währung der Rechnung 0 ergibt;
 * bei mehreren Sätzen kann das Brutto davon abweichen.
 * „Nichts bezahlt" heißt offener Rest gleich Rechnungsbetrag, gelesen auf der festgeschriebenen Rechnung (`invoiceOpen`
 * liefert für einen Entwurf 0); Verrechnungen zählen als Zahlung, ebenso eine als bereits bezahlt ausgestellte Rechnung,
 * deren Zahlung erst der Bankabgleich zuordnet. Skonto und Forderungsausfall kommen hier nicht an: Bei Netto 0 bliebe
 * weniger als der ausgebuchte Teil stehen, das weist reductionProblem vorher ab.
 * Eine Schlussrechnung zieht immer Abschläge ab: Die Korrektur ihres ganzen Rests lässt den Abschlag als Entgelt stehen,
 * erst ein Storno gibt ihn wieder frei. Sie ist deshalb keine Aufhebung der Leistung.
 */
export async function aufgehobenProblem(original: Invoice, q: Db | Tx): Promise<string | null> {
  if (original.variant === "schluss" || original.paymentMethod === "bereits_bezahlt") return null;
  const [offen] = await listInvoices(today(), original.id, q);
  if (offen?.open !== original.gross) return null;
  const { wort } = belegartWorte(original.documentType);
  return `Diese Korrektur hebt die ganze ${wort} auf. Das ist ein Storno: storniere die ${wort}, statt die Korrektur festzuschreiben`;
}

/**
 * Gesamtstand von Rechnung, festgeschriebenen Korrekturen und dieser Korrektur: Netto und Brutto in Belegwährung,
 * Netto und Steuer je Satz in Euro, dazu die Sätze, die diese Korrektur mindert. Die Korrektur zählt mit den
 * Steuerzeilen, die das Festschreiben jetzt rechnet, nicht mit den beim Speichern gerechneten: Ist seither eine andere
 * Korrektur festgeschrieben, weichen diese um Rundungscent ab (#2079).
 */
type Gesamtstand = { jeSatz: Map<number, { base: number; tax: number }>; mindert: Set<number> };

async function gesamtstand(
  invoice: Invoice,
  q: Db | Tx,
  zeilen?: InvoiceLine[],
): Promise<Gesamtstand & { eigene: TaxBreakdown[]; netto: number; problem: string | null }> {
  const { basis, taxes, calculation } = await korrekturAusGesamtstand(q, invoice, zeilen);
  const { net, problem } = correctionBalance(basis.document, calculation.totals, invoice.currency);
  const mindert = new Set(taxes.filter((t) => t.base < 0 || t.tax < 0).map((t) => t.rate));
  return { netto: net, problem, jeSatz: jeSatzAus([...basis.euro, ...taxes]), mindert, eigene: taxes };
}

/** Derselbe Stand an einem Tag: Rechnung, Korrekturen bis zu diesem Tag und diese Korrektur */
async function gesamtstandAm(
  invoice: Invoice,
  original: Invoice,
  rest: Gesamtstand & { eigene: TaxBreakdown[] },
  tag: string,
  q: Db | Tx,
): Promise<Gesamtstand> {
  const basis = await correctionBasis(q, original.id, invoice.id, tag);
  return { ...rest, jeSatz: jeSatzAus([...basis.euro, ...rest.eigene]) };
}

/**
 * Tage, an denen sich ab dem Datum der Korrektur der Stand ändert: das Datum selbst, spätere festgeschriebene Korrekturen
 * und spätere Ausbuchungen oder deren Aufhebung (Skonto und Forderungsausfall)
 */
async function stichtage(invoice: Invoice, original: Invoice, q: Db | Tx): Promise<string[]> {
  const i = schema.invoices;
  const w = schema.writeOffs;
  const korrekturen = await q
    .select({ tag: i.issueDate })
    .from(i)
    .where(and(eq(i.correctsId, original.id), eq(i.kind, "korrektur"), eq(i.status, "final"), ne(i.id, invoice.id), gt(i.issueDate, invoice.issueDate)));
  const ausbuchungen = await q
    .select({ tag: w.date })
    .from(w)
    .where(and(eq(w.invoiceId, original.id), inArray(w.kind, ["skonto", "forderungsausfall"]), gt(w.date, invoice.issueDate)));
  return [...new Set([invoice.issueDate, ...korrekturen.map((r) => r.tag), ...ausbuchungen.map((r) => r.tag)])].sort();
}

/** Netto und Steuer je Satz, summiert */
function jeSatzAus(zeilen: TaxBreakdown[]): Map<number, { base: number; tax: number }> {
  const jeSatz = new Map<number, { base: number; tax: number }>();
  for (const t of zeilen) {
    const bisher = jeSatz.get(t.rate) ?? { base: 0, tax: 0 };
    jeSatz.set(t.rate, { base: bisher.base + t.base, tax: bisher.tax + t.tax });
  }
  return jeSatz;
}
