import { addDays, belegartWorte, DUNNING_LEVELS, type DunningLevel } from "@haben/core";
import { and, eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { formatDate } from "../../../lib/format.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { reportInternalError, userMessage } from "../../errors.ts";
import { mitVersandsperre } from "../elster/index.ts";
import { haltFest, loadMailSettings } from "../mail/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { checkedInput, dunningsFor, finalInvoice, insertDunning, profilDerRechnung, type Dunning, type DunningInput, type InsertOptions } from "./dunning.ts";
import { dunningHoldMessage, dunningHoldsFor } from "./dunning-hold.ts";
import type { Versand } from "./external-finalize.ts";
import { dunningMailDraft, sendDunningMail } from "./invoice-mail.ts";
import { getInvoice, type Invoice } from "./invoices.ts";
import { customerEmail } from "./mail-empfaenger.ts";
import { geltendeMahnungen, letzteStufe, nextLevel } from "./mahnstufe.ts";
import { importedDunnings } from "./mahnung-altbestand.ts";
import { mahnTexte } from "./mahnung-texte.ts";
import { faelligeForderung } from "./ratenzahlung.ts";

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
  /** Bei einer Ratenzahlung (#4065) auch die Beträge, die eine Rate bezahlen würden */
  raten: readonly number[];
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

type Gelistet = NonNullable<Awaited<ReturnType<typeof finalInvoice>>>;

/** Neueste Mahnung dieser Stufe zur heutigen Forderung; undefined, solange Haben in dieser Stufe nicht gemahnt hat */
async function dunningOfLevel(q: Db | Tx, invoice: Gelistet | undefined, level: DunningLevel): Promise<Dunning | undefined> {
  return invoice && geltendeMahnungen(invoice, await dunningsFor([invoice.id], q)).find((d) => d.level === level);
}

/** Mahnung der Stufe, unter der Sperre der Rechnung höchstens einmal, auch bei einem gleichzeitigen Aufruf */
export async function createOnce(actor: string, input: DunningInput, today: string, optionen?: InsertOptions): Promise<{ dunning: Dunning; created: boolean }> {
  const checked = await checkedInput(input, today);
  return withActor(actor, async (tx) => {
    await tx.select({ id: schema.invoices.id }).from(schema.invoices).where(eq(schema.invoices.id, input.invoiceId)).for("update");
    const now = await dunningOfLevel(tx, await finalInvoice(input.invoiceId, today, tx), input.level);
    return now ? { dunning: now, created: false } : { dunning: await insertDunning(tx, input, today, checked, optionen), created: true };
  });
}

/** Eingabe wie das Formular sie vorschlägt: Frist, Gebühr der Stufe, Einleitung und Schluss aus den Einstellungen; `raten`: wie viele fehlen (#4065) */
async function vorgaben(
  { id: invoiceId, documentType }: Invoice,
  { today, level, flatFee, interest }: ExternalDunningInput,
  raten: number | undefined,
): Promise<DunningInput> {
  const [{ dunning }, texts] = await Promise.all([loadCompany(), profilDerRechnung(invoiceId).then((profil) => mahnTexte(profil, documentType, raten))]);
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

interface VersandWege {
  /** Statt der Adresse des Kunden für Mahnungen */
  to?: string;
  /** Was unmittelbar vor dem Senden noch dagegen spricht; auf Versandplatz und Sperre wartet ein Aufruf womöglich länger */
  hindernis?: () => Promise<string | null>;
}

async function sendUnlessSent(actor: string, dunningId: string, today: string, { to, hindernis }: VersandWege): Promise<Versand> {
  if (await schonGesendet(dunningId)) return { status: "schon_gesendet" };
  const draft = await dunningMailDraft(dunningId);
  const mail = { to: to ?? draft.to, subject: draft.subject, body: draft.body, copyToMe: false, ansprechpartnerCopy: false };
  const grund = await hindernis?.();
  if (grund) {
    const [dunning] = await db.select({ invoiceId: schema.dunnings.invoiceId }).from(schema.dunnings).where(eq(schema.dunnings.id, dunningId));
    await haltFest(actor, { kind: "mahnung", to: mail.to, subject: mail.subject, invoiceId: dunning?.invoiceId, dunningId }, grund);
    return { status: "fehlgeschlagen", fehler: grund };
  }
  const result = await sendDunningMail(actor, dunningId, mail, today);
  return result.ok ? { status: "gesendet" } : { status: "fehlgeschlagen", fehler: result.error ?? "unbekannter Fehler" };
}

/** Mail mit der Vorlage der Stufe, höchstens eine erfolgreiche je Mahnung, wie beim Festschreiben (external-finalize.ts) */
export async function sendOnce(actor: string, dunningId: string, today: string, wege: VersandWege = {}): Promise<Versand> {
  try {
    return await mitVersandsperre(`haben.mahnung-versand.${dunningId}`, () => sendUnlessSent(actor, dunningId, today, wege));
  } catch (error) {
    return { status: "fehlgeschlagen", fehler: userMessage(error) ?? reportInternalError("Versand einer Mahnung mit der Vorlage", error) };
  }
}

/** Beträge, mit denen der Kunde bei einer Ratenzahlung vermutlich überweist: alles Fehlende auf einmal oder eine offene Rate */
export function ratenbetraege(invoice: Gelistet, today: string): number[] {
  if (!invoice.raten) return [];
  const offen = invoice.raten.stand.filter((r) => r.open > 0).map((r) => r.open);
  return [...new Set([faelligeForderung(invoice, today).betrag, ...offen])].filter((betrag) => betrag > 0);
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
  const listed = await finalInvoice(id, input.today);
  const before = await dunningOfLevel(db, listed, input.level);
  // Eine vorhandene Stufe ohne neue Mail ist nur eine Antwort; alles andere mahnt und fragt vorher Zahlung und Bankabgleich
  if (before && (!input.senden || (await schonGesendet(before.id)))) return { ok: true, dunning: before, created: false, versand: await versenden(before) };
  const keine = before ? "Keine Mahnung gesendet." : "Keine Mahnung erstellt.";
  const { invoice } = checked;
  const worte = belegartWorte(invoice.documentType);
  const veraltet = before && listed ? await nichtMehrZuSenden(before, listed, input.today, worte.wort) : null;
  if (veraltet) return abgelehnt("unprocessable", `${veraltet} ${keine}`);
  const problem = input.senden ? await mailProblem(invoice) : null;
  if (problem) return abgelehnt("unprocessable", `${problem} ${keine}`);
  const open = listed?.open ?? 0;
  if (before && open <= 0) return abgelehnt("unprocessable", `Für diese ${worte.wort} ist nichts offen. ${keine}`);
  const raten = listed ? ratenbetraege(listed, input.today) : [];
  if (open > 0 && (await input.eingangOffen({ number: invoice.number ?? "", paymentReference: invoice.paymentReference, open, raten }))) {
    return abgelehnt("unprocessable", `${eingangOffen(worte)} ${keine}`);
  }
  if (before) return { ok: true, dunning: before, created: false, versand: await versenden(before) };
  const fehlend = listed && faelligeForderung(listed, input.today).raten?.length;
  const { dunning, created } = await createOnce(actor, await vorgaben(checked.invoice, input, fehlend), input.today);
  return { ok: true, dunning, created, versand: await versenden(dunning) };
}

/**
 * Warum eine vorhandene Mahnung nicht mehr per Mail hinausgeht, sonst null: Es gibt zur heutigen Forderung schon eine höhere
 * Stufe (wie in Haben geht eine frühere nicht mehr), oder ihre Frist ist abgelaufen, dann ist die nächste Stufe dran.
 */
async function nichtMehrZuSenden(dunning: Dunning, invoice: Gelistet, today: string, wort: string): Promise<string | null> {
  const { hoechste } = letzteStufe(invoice, await dunningsFor([invoice.id]), new Map());
  if (hoechste && hoechste.level > dunning.level) {
    return `Zu dieser ${wort} gibt es schon die ${DUNNING_LEVELS[hoechste.level as DunningLevel].label}; eine frühere Stufe geht nicht mehr hinaus.`;
  }
  if (dunning.dueDate < today) return `Die Frist dieser Mahnung ist am ${formatDate(dunning.dueDate)} abgelaufen; dran ist die nächste Stufe.`;
  return null;
}

/** Mahnstand einer festgeschriebenen Rechnung wie unter Mahnwesen; null, wenn es keine gibt */
export async function dunningStatus(id: string, today: string) {
  const invoice = await finalInvoice(id, today);
  if (!invoice) return null;
  const [dunnings, imported, holds] = await Promise.all([dunningsFor([id]), importedDunnings([id]), dunningHoldsFor([id], today)]);
  const { last, hoechste, before } = letzteStufe(invoice, dunnings, imported);
  const holdUntil = holds.get(id)?.until ?? null;
  const faellig = invoice.kind === "rechnung" && invoice.listStatus === "ueberfaellig" ? Math.max(0, faelligeForderung(invoice, today).betrag) : 0;
  const overdue = faellig > 0;
  return {
    invoice,
    faellig,
    dunnings,
    overdue,
    holdUntil,
    nextLevel: overdue && !holdUntil ? nextLevel(hoechste, before) : null,
    waiting: Boolean(last ? last.dueDate >= today : before?.dueDate && before.dueDate >= today),
  };
}
