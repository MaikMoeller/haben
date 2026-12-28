import { datumDeutsch, germanDay, tageBis } from "@haben/core";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { stockendeAbrufe, type StockenderAbruf } from "../bank/index.ts";
import { baseUrl, berlinHour, escapeHtml, loadReminderSettings, MAIL_ACTOR, MailError, send } from "../mail/index.ts";
import { type UngueltigeUstId, ungueltigeUstIdNrn } from "../umsatzsteuer/index.ts";
import { type Frist, istSteuerfrist, listFristen } from "./fristen.ts";

/**
 * Erinnerungen an Steuer- und Vertragsfristen per E-Mail; Versand und Protokoll über mail. Dazu einmal je Antwort jede USt-IdNr. eines
 * Kunden, die das BZSt nicht gültig nennt (#1489), und einmal je Störung jeden Kontoabruf, der stockt (#4221), beides auch wenn
 * gerade keine Frist ansteht.
 */

/** Zeile, die in jeder Erinnerung unten steht, etwa die Warnung vor dem Mindestbestand (#1381); link ist ein Pfad in Haben */
export interface MailHinweis {
  text: string;
  link: string;
}

function wann(tage: number): string {
  if (tage < 0) return `seit ${-tage} Tag${tage === -1 ? "" : "en"} überfällig`;
  if (tage === 0) return "heute";
  if (tage === 1) return "morgen";
  return `in ${tage} Tagen`;
}

const istVertrag = ({ frist }: { frist: Frist }) => frist.art === "vertrag";

/** Den Grund eines Fehlers, bei dem Haben es weiter versucht, nennt nur das Abrufprotokoll, sonst steht er an der Verbindung */
const abrufLink = (grund: StockenderAbruf["grund"]) => `/einstellungen?bereich=bank${grund === "fehler" ? "#abrufprotokoll" : ""}`;

const STAND: Record<StockenderAbruf["grund"], (seit: string) => string> = {
  tan: () => "Freigabe nötig (TAN)",
  abgelaufen: () => "Freigabe abgelaufen oder widerrufen",
  angehalten: (seit) => `fehlgeschlagen seit ${datumDeutsch(seit)}, Haben versucht es nicht mehr von selbst`,
  fehler: (seit) => `fehlgeschlagen seit ${datumDeutsch(seit)}`,
};

/** Was eine Erinnerung nennt; jeder Teil kann allein eine Mail auslösen */
interface Inhalt {
  /** Was heute erinnert wird */
  fristen: { frist: Frist; tage: number }[];
  /** Stockende Kontoabrufe und ungültige Nummern, die noch in keiner Mail standen */
  abrufe: readonly StockenderAbruf[];
  ustIds: readonly UngueltigeUstId[];
}

/** Betreff: die Frist, sonst die Zahl der Fristen, ohne Fristen die Kontoabrufe, zuletzt die USt-IdNrn. */
function betreff({ fristen, abrufe, ustIds }: Inhalt): string {
  if (fristen.length === 1) return `Frist ${wann(fristen[0]!.tage)}: ${fristen[0]!.frist.titel}`;
  if (fristen.length > 1) {
    const art = fristen.every(istVertrag) ? "Vertragsfristen" : fristen.every(({ frist }) => istSteuerfrist(frist)) ? "Steuerfristen" : "Fristen";
    return `${fristen.length} ${art} stehen an`;
  }
  if (abrufe.length > 0) return abrufe.length === 1 ? `Kontoabruf stockt: ${abrufe[0]!.bank}` : `${abrufe.length} Kontoabrufe stocken`;
  return ustIds.length === 1 ? `USt-IdNr. von ${ustIds[0]!.kontakt} laut BZSt nicht gültig` : `${ustIds.length} USt-IdNrn. laut BZSt nicht gültig`;
}

/** Ein Abschnitt der Mail; link ist ein Pfad in Haben */
interface Abschnitt {
  titel?: string;
  eintraege: { text: string; detail?: string; link: string }[];
}

/** Die Abschnitte in der Reihenfolge der Mail: Fristen ohne Überschrift, Vertragsfristen (#4050), Kontoabrufe (#4221), USt-IdNrn. */
function abschnitte({ fristen, abrufe, ustIds }: Inhalt): Abschnitt[] {
  const zeile = ({ frist, tage }: Inhalt["fristen"][number]) => ({
    text: `${datumDeutsch(frist.datum)} (${wann(tage)}): ${frist.titel}`,
    detail: frist.detail,
    link: frist.link,
  });
  return [
    { eintraege: fristen.filter((f) => !istVertrag(f)).map(zeile) },
    { titel: "Vertragsfristen; abhaken lassen sie sich an der Vorlage:", eintraege: fristen.filter(istVertrag).map(zeile) },
    {
      titel: "Kontoabruf stockt; bis du ihn unter Einstellungen › Bank wieder in Gang bringst, fehlen neue Umsätze:",
      eintraege: abrufe.map((a) => ({ text: `${a.bank}: ${STAND[a.grund](a.seit)}`, link: abrufLink(a.grund) })),
    },
    {
      titel: "USt-IdNr. laut BZSt nicht gültig; vor der nächsten Leistung mit dem Kunden klären:",
      eintraege: ustIds.map((u) => ({
        text: `${u.nummer} (${u.kontakt}): ${u.meldung}, Antwort vom ${datumDeutsch(germanDay(u.anfrageZeitpunkt))}`,
        link: `/kontakte/${u.contactId}`,
      })),
    },
  ].filter((a) => a.eintraege.length > 0);
}

/** Inhalt einer Erinnerung; hinweis steht unter den Abschnitten und löst selbst keine Mail aus */
function fristenMail(inhalt: Inhalt, today: string, hinweis: MailHinweis | null) {
  const teile = abschnitte(inhalt);
  const text = [
    `Erinnerung von Haben, Stand ${datumDeutsch(today)}:`,
    ...teile.map(({ titel, eintraege }) =>
      [
        ...(titel ? [titel] : []),
        ...eintraege.map((e) => [`- ${e.text}`, ...(e.detail === undefined ? [] : [e.detail]), `${baseUrl()}${e.link}`].join("\n  ")),
      ].join("\n"),
    ),
    ...(hinweis ? [`${hinweis.text}\n${baseUrl()}${hinweis.link}`] : []),
    `Alle Fristen: ${baseUrl()}/fristen`,
  ].join("\n\n");
  const verweis = (link: string, inhaltText: string) => `<a href="${escapeHtml(baseUrl() + link)}">${escapeHtml(inhaltText)}</a>`;
  const html = [
    `<p>Erinnerung von Haben, Stand ${datumDeutsch(today)}:</p>`,
    ...teile.flatMap(({ titel, eintraege }) => [
      ...(titel ? [`<p>${escapeHtml(titel)}</p>`] : []),
      "<ul>",
      ...eintraege.map((e) => `<li>${verweis(e.link, e.text)}${e.detail === undefined ? "" : `<br><small>${escapeHtml(e.detail)}</small>`}</li>`),
      "</ul>",
    ]),
    ...(hinweis ? [`<p>${verweis(hinweis.link, hinweis.text)}</p>`] : []),
    `<p>${verweis("/fristen", "Alle Fristen in Haben")}</p>`,
  ].join("\n");
  return { subject: betreff(inhalt), text, html };
}

/** Schlüssel, zu denen schon erfolgreich erinnert wurde */
async function sentReminderKeys(): Promise<Set<string>> {
  const rows = await db
    .select({ keys: schema.mailLog.reminderKeys })
    .from(schema.mailLog)
    .where(and(eq(schema.mailLog.kind, "fristen"), eq(schema.mailLog.ok, true)));
  return new Set(rows.flatMap((r) => r.keys));
}

/**
 * Für den Scheduler: Erinnert an offene Fristen, die heute genau eine der eingestellten Tageszahlen entfernt
 * sind, und an überfällige einmal. Jede Frist und Stufe nur einmal; mehrere Fristen in einer Mail.
 * Verpasste Stufen (Server war aus) holt der nächste Lauf nach, solange die Frist noch nicht vorbei ist. `hinweis` fragt
 * der Lauf nur, wenn er ohnehin eine Mail schickt; der Scheduler gibt die Warnung vor dem Mindestbestand mit, weil
 * liquiditaet über finanzamt liegt.
 */
export async function runDueFristenMails(today: string, now = new Date(), hinweis: () => Promise<MailHinweis | null> = async () => null) {
  const settings = await loadReminderSettings();
  if (!settings?.remindersEnabled || berlinHour(now) < 7) return null;
  const stufen = [...settings.reminderDays].sort((a, b) => b - a);
  const sent = await sentReminderKeys();
  const [fristen, ungueltig, abrufe] = await Promise.all([listFristen(today), ungueltigeUstIdNrn(today), stockendeAbrufe(today, sent)]);
  const neu: { frist: Frist; tage: number; key: string }[] = [];
  for (const frist of fristen) {
    if (frist.status === "erledigt") continue;
    const tage = tageBis(frist.datum, today);
    if (tage < 0) {
      // Überfällig: einmal erinnern, außer bei Zahlungshinweisen und abgelaufenen Einspruchsfristen
      const key = `${frist.id}:ueberfaellig`;
      if (frist.status === "offen" && frist.art !== "einspruch" && !sent.has(key)) neu.push({ frist, tage, key });
      continue;
    }
    // Die engste Stufe, die schon erreicht ist; frühere, noch nicht gesendete Stufen entfallen
    const stufe = stufen.filter((s) => tage <= s).at(-1);
    if (stufe === undefined) continue;
    const key = `${frist.id}:${stufe}`;
    if (!sent.has(key)) neu.push({ frist, tage, key });
  }
  // Je Antwort einmal: Eine neue ungültige Antwort zur selben Nummer erinnert wieder
  const ustIds = ungueltig.filter((u) => !sent.has(`ustid:${u.bestaetigungId}`));
  if (neu.length === 0 && ustIds.length === 0 && abrufe.length === 0) return { sent: 0 };
  // Ein Fehler im Hinweis hält die Erinnerung an Fristen nicht auf
  const zusatz = await hinweis().catch((error: unknown) => {
    console.warn("Fristen-Erinnerung: Hinweis nicht berechnet", error);
    return null;
  });
  const mail = fristenMail({ fristen: neu, abrufe, ustIds }, today, zusatz);
  const reminderKeys = [...neu.map((n) => n.key), ...abrufe.flatMap((a) => a.schluessel), ...ustIds.map((u) => `ustid:${u.bestaetigungId}`)];
  const result = await send(MAIL_ACTOR, { kind: "fristen", to: settings.reminderTo, systemversand: "system" in settings, ...mail, reminderKeys });
  if (!result.ok) throw new MailError(`Erinnerung nicht gesendet: ${result.error}`);
  return { sent: neu.length };
}
