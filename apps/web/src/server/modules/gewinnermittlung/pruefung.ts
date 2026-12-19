import { ACCOUNTS, carriesForward, isEinzelunternehmen, isPrivateAccount, postenOf, type Kontenrahmen } from "@haben/core";
import { and, eq, gte, inArray, lt } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { type Company, wirtschaftsjahrDerFirma } from "../stammdaten/index.ts";
import { offeneAfaText } from "../../../lib/offene-afa.ts";
import { offeneAfa } from "../buchhaltung/index.ts";
import { GewinnermittlungError } from "./eingabe.ts";

type Beginn = { year: number; kind: "wechsel" | "direkt" };
/** Beide Ausgangslagen bleiben getrennt: keine Umdeutung vorhandener EÜR-Bücher beim direkten Start. */
export async function einstiegHindernisse(q: Db | Tx, firma: Company, input: Beginn, today: string): Promise<string[]> {
  const { year, kind } = input;
  // Erster Tag des Bilanzjahres, eines Wirtschaftsjahres der Firma (#2880)
  const datum = wirtschaftsjahrDerFirma(firma, year).von;
  const hinweise: string[] = [];
  if (!isEinzelunternehmen(firma.rechtsform)) hinweise.push("Der Bilanzstart ist für Einzelunternehmen und e.K. vorgesehen.");
  if (firma.bilanzAbJahr !== null) hinweise.push("Der Einstieg zur Bilanz ist bereits festgeschrieben.");
  if (datum > today) hinweise.push("Festschreiben geht frühestens am ersten Tag des Bilanzjahres.");
  const [spaeter] = await q.select({ id: schema.journalEntries.id }).from(schema.journalEntries).where(gte(schema.journalEntries.date, datum)).limit(1);
  if (spaeter) hinweise.push("Ab dem gewählten Bilanzjahr gibt es bereits Buchungen. Der Einstieg muss davor erfolgen.");
  const [abgegeben] = await q
    .select({ year: schema.annualSubmissions.year })
    .from(schema.annualSubmissions)
    .where(
      and(
        eq(schema.annualSubmissions.form, "euer"),
        eq(schema.annualSubmissions.ok, true),
        inArray(schema.annualSubmissions.kind, ["send", "vermerk"]),
        // Direkteinstieg ordnet auch frühere Jahre als Bilanz ein; beim Wechsel bleibt das Vorjahr EÜR.
        kind === "wechsel" ? gte(schema.annualSubmissions.year, year) : undefined,
      ),
    )
    .limit(1);
  if (abgegeben)
    hinweise.push(`Für ${abgegeben.year} ist bereits eine erfolgreiche EÜR-Abgabe hinterlegt. Dieses Jahr darf nicht nachträglich zum Bilanzjahr werden.`);
  if (kind === "direkt") {
    const [vorher] = await q.select({ id: schema.journalEntries.id }).from(schema.journalEntries).where(lt(schema.journalEntries.date, datum)).limit(1);
    if (vorher) hinweise.push("Es gibt bereits frühere Buchungen in Haben. Für bisherige EÜR-Bücher wähle den Wechsel von EÜR zur Bilanz.");
  } else {
    if (!(await euerVorjahrAbgeschlossen(q, year)))
      hinweise.push(`Das letzte EÜR-Jahr ${year - 1} ist noch offen: zuerst die EÜR-Abgabe vermerken oder das Jahr abschließen.`);
    const offen = await offeneAfa(year - 1, q);
    if (offen.anlagen + offen.fahrzeuge > 0) hinweise.push(`Für ${offeneAfaText(offen)} ist die AfA bzw. Privatnutzung des Vorjahres noch nicht gebucht.`);
  }
  return hinweise;
}

/** Ein Abgabevermerk oder die bestehende Jahressperre schließen das letzte EÜR-Jahr ab. */
export async function euerVorjahrAbgeschlossen(q: Db | Tx, year: number): Promise<boolean> {
  const [abschluss] = await q
    .select({ year: schema.yearClosings.year })
    .from(schema.yearClosings)
    .where(eq(schema.yearClosings.year, year - 1));
  const [euer] = await q
    .select({ id: schema.annualSubmissions.id })
    .from(schema.annualSubmissions)
    .where(
      and(
        eq(schema.annualSubmissions.year, year - 1),
        eq(schema.annualSubmissions.form, "euer"),
        eq(schema.annualSubmissions.ok, true),
        inArray(schema.annualSubmissions.kind, ["send", "vermerk"]),
      ),
    )
    .limit(1);
  return Boolean(abschluss || euer);
}

/** Eröffnungskapital wird berechnet; Erfolgs-, Privat- und Vortragskonten sind keine Eröffnungsbestände. */
export function pruefeBestaende(kr: Kontenrahmen, rows: readonly { account: string; saldo: number }[]): void {
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.account)) throw new GewinnermittlungError(`Konto ${r.account} kommt mehrfach vor.`);
    seen.add(r.account);
    if (
      !carriesForward(kr, r.account) ||
      r.account.startsWith("9") ||
      isPrivateAccount(kr, r.account) ||
      !postenOf(kr, r.account) ||
      postenOf(kr, r.account) === "passiva.A"
    )
      throw new GewinnermittlungError(`Konto ${r.account} ist kein zulässiger Eröffnungsbestand; Inhaberkapital wird aus den Beständen berechnet.`);
    if (r.account === ACCOUNTS[kr].kasse && r.saldo < 0) throw new GewinnermittlungError("Die Kasse darf keinen negativen Anfangsbestand haben.");
  }
}
