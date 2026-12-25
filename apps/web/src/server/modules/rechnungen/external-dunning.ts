import { addDays, belegartWorte, DUNNING_LEVELS, type DunningLevel } from "@haben/core";
import { and, eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { formatDate } from "../../../lib/format.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { reportInternalError, userMessage } from "../../errors.ts";
import { mitVersandsperre } from "../elster/index.ts";
import { loadMailSettings } from "../mail/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { checkedInput, dunningsFor, finalInvoice, insertDunning, nextLevel, profilDerRechnung, type Dunning, type DunningInput } from "./dunning.ts";
import { dunningHoldMessage, dunningHoldsFor } from "./dunning-hold.ts";
import type { Versand } from "./external-finalize.ts";
import { dunningMailDraft, sendDunningMail } from "./invoice-mail.ts";
import { getInvoice, type Invoice } from "./invoices.ts";
import { customerEmail } from "./mail-empfaenger.ts";
import { importedDunnings } from "./mahnung-altbestand.ts";
import { mahnTexte } from "./mahnung-texte.ts";

/*
 * Mahnung über die REST-API (#3562) für überfällige Rechnungen der Quelle des Tokens: die gewählte Stufe mit Frist,
 * Gebühr und Texten aus den Einstellungen, wie sie das Formular unter Mahnwesen vorschlägt, auf Wunsch per E-Mail mit der
 * Vorlage der Stufe. Jede Stufe entsteht höchstens einmal; ein wiederholter Aufruf liefert die vorhandene Mahnung.
 *
 * Offen ist eine Rechnung für Haben, solange keine Zahlung zugeordnet ist. Von Hand fällt ein Eingang im Bankabgleich
 * vor dem Mahnen eher auf, ein Dienst merkt ihn nicht. Darum fragt Haben vor jeder neuen Mahnung und jeder Mail den
 * Bankabgleich (`eingangOffen`); passt dort ein Eingang, mahnt es nicht.
 */

type Ablehnung = { ok: false; code: "not_found" | "forbidden" | "unprocessable"; message: string };

const abgelehnt = (code: Ablehnung["code"], message: string): Ablehnung => ({ ok: false, code, message });

/** Was der Bankabgleich zur Rechnung wissen muss, um einen passenden Eingang zu finden */
export interface ZuMahnendeRechnung {
  number: string;
  /** Verwendungszweck (BT-83), leer bei eigenen Rechnungen */
  paymentReference: string;
  open: number;
}

export interface ExternalDunningInput {
  source: string;
  today: string;
  level: DunningLevel;
  senden: boolean;
  flatFee: boolean;
  interest: "geschaeftskunde" | "verbraucher" | null;
  /** Liegt im Bankabgleich ein nicht zugeordneter Eingang, der zur Rechnung passt? Kommt aus dem Modul bank, das hier nicht importiert werden darf */
  eingangOffen: (rechnung: ZuMahnendeRechnung) => Promise<boolean>;
}

const eingangOffen = ({ wort, nummer }: ReturnType<typeof belegartWorte>) =>
  `Im Bankabgleich liegt ein noch nicht zugeordneter Zahlungseingang, der zu dieser ${wort} passt (${nummer} oder offener Betrag). Ordne ihn in Haben zu oder prüfe ihn, dann lässt sich mahnen.`;

/** Die festgeschriebene Rechnung der Quelle, oder warum das Token sie nicht mahnen darf */
async function rechnungDerQuelle(id: string, source: string): Promise<{ ok: true; invoice: Invoice } | Ablehnung> {
  const found = await getInvoice(id);
  if (!found) return abgelehnt("not_found", "Rechnung nicht gefunden.");
  const { invoice } = found;
  // Ohne externe Referenz 422 wie beim Festschreiben (external-finalize.ts), eine fremde Quelle 403
  if (!invoice.externalSource) return abgelehnt("unprocessable", "Über die API lassen sich nur Rechnungen mit externer Referenz (externalSource) mahnen.");
  if (invoice.externalSource !== source) {
    return abgelehnt("forbidden", `Dieses Token darf nur Rechnungen der Quelle „${source}“ mahnen, diese Rechnung kommt aus „${invoice.externalSource}“.`);
  }
  if (invoice.kind !== "rechnung") return abgelehnt("unprocessable", "Über die API lassen sich nur Rechnungen mahnen, keine Stornos oder Korrekturen.");
  if (invoice.status === "draft") return abgelehnt("unprocessable", "Die Rechnung ist ein Entwurf. Einen Entwurf änderst oder löschst du.");
  return { ok: true, invoice };
}

/** Neueste Mahnung dieser Stufe; undefined, solange Haben in dieser Stufe nicht gemahnt hat */
async function dunningOfLevel(q: Db | Tx, invoiceId: string, level: DunningLevel): Promise<Dunning | undefined> {
  return (await dunningsFor([invoiceId], q)).find((d) => d.level === level);
}

/** Mahnung der Stufe, unter der Sperre der Rechnung höchstens einmal, auch bei einem gleichzeitigen Aufruf */
async function createOnce(actor: string, input: DunningInput, today: string): Promise<{ dunning: Dunning; created: boolean }> {
  const checked = await checkedInput(input, today);
  return withActor(actor, async (tx) => {
    await tx.select({ id: schema.invoices.id }).from(schema.invoices).where(eq(schema.invoices.id, input.invoiceId)).for("update");
    const now = await dunningOfLevel(tx, input.invoiceId, input.level);
    return now ? { dunning: now, created: false } : { dunning: await insertDunning(tx, input, today, checked), created: true };
  });
}

/** Eingabe wie das Formular sie vorschlägt: Frist, Gebühr der Stufe, Einleitung und Schluss aus den Einstellungen */
async function vorgaben({ id: invoiceId, documentType }: Invoice, { today, level, flatFee, interest }: ExternalDunningInput): Promise<DunningInput> {
  const [{ dunning }, texts] = await Promise.all([loadCompany(), profilDerRechnung(invoiceId).then((profil) => mahnTexte(profil, documentType))]);
  const fee = dunning.fees[String(level) as "1" | "2" | "3"] ?? 0;
  return { invoiceId, level, dueDate: addDays(today, dunning.deadlineDays), fee, flatFee, interest, ...texts[level] };
}

async function mailProblem(invoice: { buyer: unknown; contactId: string | null }): Promise<string | null> {
  if (!(await loadMailSettings())) return "Es ist kein E-Mail-Zugang eingerichtet (Einstellungen › E-Mail-Versand).";
  if (!(await customerEmail(invoice, "mahnung"))) return "Der Kunde hat keine E-Mail-Adresse.";
  return null;
}

async function schonGesendet(dunningId: string): Promise<boolean> {
  const [sent] = await db
    .select({ id: schema.mailLog.id })
    .from(schema.mailLog)
    .where(and(eq(schema.mailLog.dunningId, dunningId), eq(schema.mailLog.ok, true)))
    .limit(1);
  return Boolean(sent);
}

async function sendUnlessSent(actor: string, dunningId: string, today: string): Promise<Versand> {
  if (await schonGesendet(dunningId)) return { status: "schon_gesendet" };
  const draft = await dunningMailDraft(dunningId);
  const mail = { to: draft.to, subject: draft.subject, body: draft.body, copyToMe: false, ansprechpartnerCopy: false };
  const result = await sendDunningMail(actor, dunningId, mail, today);
  return result.ok ? { status: "gesendet" } : { status: "fehlgeschlagen", fehler: result.error ?? "unbekannter Fehler" };
}

/** Mail mit der Vorlage der Stufe, höchstens eine erfolgreiche je Mahnung, wie beim Festschreiben (external-finalize.ts) */
async function sendOnce(actor: string, dunningId: string, today: string): Promise<Versand> {
  try {
    return await mitVersandsperre(`haben.mahnung-versand.${dunningId}`, () => sendUnlessSent(actor, dunningId, today));
  } catch (error) {
    return { status: "fehlgeschlagen", fehler: userMessage(error) ?? reportInternalError("Versand einer Mahnung über die API", error) };
  }
}

/** Mahnt in der gewählten Stufe und versendet auf Wunsch; gibt es die Stufe schon, kommt sie zurück und geht höchstens einmal per Mail */
export async function dunExternalInvoice(
  actor: string,
  id: string,
  input: ExternalDunningInput,
): Promise<{ ok: true; dunning: Dunning; created: boolean; versand: Versand } | Ablehnung> {
  const checked = await rechnungDerQuelle(id, input.source);
  if (!checked.ok) return checked;
  // Ausgenommen lehnt auch die Wiederholung ab: Der Dienst soll das Datum erfahren, statt die alte Mahnung zu verschicken
  const hold = (await dunningHoldsFor([id], input.today)).get(id);
  if (hold) return abgelehnt("unprocessable", dunningHoldMessage(checked.invoice.documentType, hold.until));
  const versenden = async (dunning: Dunning) => (input.senden ? await sendOnce(actor, dunning.id, input.today) : { status: "nicht_verlangt" as const });
  const before = await dunningOfLevel(db, id, input.level);
  // Eine vorhandene Stufe ohne neue Mail ist nur eine Antwort; alles andere mahnt und fragt vorher Zahlung und Bankabgleich
  if (before && (!input.senden || (await schonGesendet(before.id)))) return { ok: true, dunning: before, created: false, versand: await versenden(before) };
  const keine = before ? "Keine Mahnung gesendet." : "Keine Mahnung erstellt.";
  const { invoice } = checked;
  const worte = belegartWorte(invoice.documentType);
  const veraltet = before ? await nichtMehrZuSenden(before, input.today, worte.wort) : null;
  if (veraltet) return abgelehnt("unprocessable", `${veraltet} ${keine}`);
  const problem = input.senden ? await mailProblem(invoice) : null;
  if (problem) return abgelehnt("unprocessable", `${problem} ${keine}`);
  const open = (await finalInvoice(id, input.today))?.open ?? 0;
  if (before && open <= 0) return abgelehnt("unprocessable", `Für diese ${worte.wort} ist nichts offen. ${keine}`);
  if (open > 0 && (await input.eingangOffen({ number: invoice.number ?? "", paymentReference: invoice.paymentReference, open }))) {
    return abgelehnt("unprocessable", `${eingangOffen(worte)} ${keine}`);
  }
  if (before) return { ok: true, dunning: before, created: false, versand: await versenden(before) };
  const { dunning, created } = await createOnce(actor, await vorgaben(checked.invoice, input), input.today);
  return { ok: true, dunning, created, versand: await versenden(dunning) };
}

/**
 * Warum eine vorhandene Mahnung nicht mehr per Mail hinausgeht, sonst null: Es gibt schon eine höhere Stufe (wie in Haben
 * geht eine frühere nicht mehr), oder ihre Frist ist abgelaufen, dann ist die nächste Stufe dran.
 */
async function nichtMehrZuSenden(dunning: Dunning, today: string, wort: string): Promise<string | null> {
  const [neueste] = await dunningsFor([dunning.invoiceId]);
  if (neueste && neueste.level > dunning.level) {
    return `Zu dieser ${wort} gibt es schon die ${DUNNING_LEVELS[neueste.level as DunningLevel].label}; eine frühere Stufe geht nicht mehr hinaus.`;
  }
  if (dunning.dueDate < today) return `Die Frist dieser Mahnung ist am ${formatDate(dunning.dueDate)} abgelaufen; dran ist die nächste Stufe.`;
  return null;
}

/** Mahnstand einer festgeschriebenen Rechnung wie unter Mahnwesen; null, wenn es keine gibt */
export async function dunningStatus(id: string, today: string) {
  const invoice = await finalInvoice(id, today);
  if (!invoice) return null;
  const [dunnings, imported, holds] = await Promise.all([dunningsFor([id]), importedDunnings([id]), dunningHoldsFor([id], today)]);
  const [last] = dunnings;
  const holdUntil = holds.get(id)?.until ?? null;
  const before = imported.get(id);
  const overdue = invoice.kind === "rechnung" && invoice.listStatus === "ueberfaellig" && invoice.open > 0;
  return {
    invoice,
    dunnings,
    overdue,
    holdUntil,
    nextLevel: overdue && !holdUntil ? nextLevel(last, before) : null,
    waiting: Boolean(last ? last.dueDate >= today : before?.dueDate && before.dueDate >= today),
  };
}
