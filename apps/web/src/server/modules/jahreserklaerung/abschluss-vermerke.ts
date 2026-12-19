import { gewinnermittlungImJahr, isKapitalgesellschaft } from "@haben/core";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { today } from "../../today.ts";
import { underSendLock } from "../elster/index.ts";
import { loadCompany, wirtschaftsjahrDerFirma } from "../stammdaten/index.ts";

/*
 * Vermerke zum Jahresabschluss einer GmbH oder UG (#2174): Gibt die Steuerberatung die E-Bilanz ab (§ 5b EStG) oder
 * hinterlegt sie die Bilanz beim Unternehmensregister (§ 326 Abs. 2 HGB), weiß Haben davon nichts. Der Vermerk hält den Tag
 * fest; damit ist die Frist der E-Bilanz erledigt (finanzamt/fristen.ts) und der Ablauf der Seite Jahresabschluss steht beim
 * nächsten Schritt. Anders als der Vermerk einer Jahreserklärung (vermerk.ts) trägt er kein Transferticket und lässt sich
 * zurücknehmen: Er belegt keine Abgabe gegenüber dem Finanzamt, er ersetzt nur das Häkchen im Ablauf. Keine Buchung hängt
 * daran; jede Änderung steht im Audit-Log.
 */

export class AbschlussVermerkError extends UserError {}

export type AbschlussVermerkArt = "ebilanz" | "hinterlegung";

const LABEL: Record<AbschlussVermerkArt, string> = { ebilanz: "Die Übermittlung der E-Bilanz", hinterlegung: "Die Hinterlegung" };

export const abschlussVermerkSchema = z.object({
  datum: z.iso.date("Bitte den Tag angeben."),
  note: z.string().trim().max(500, "Die Notiz ist zu lang.").optional(),
});

export interface AbschlussVermerk {
  datum: string;
  note: string | null;
  createdAt: Date;
}

/** Was gegen den Tag spricht, ohne Datenbank: frühestens am Tag nach dem Stichtag (Ende des Wirtschaftsjahres), nicht in der Zukunft */
export function abschlussVermerkProblem(year: number, stichtag: string, datum: string, heute: string): string | null {
  if (datum > heute) return "Der Tag liegt in der Zukunft.";
  if (datum <= stichtag) return `Der Tag liegt vor dem Ende des Geschäftsjahres ${year}.`;
  return null;
}

/** Beide Vermerke eines Jahres, je Art oder null */
export async function abschlussVermerke(year: number): Promise<Record<AbschlussVermerkArt, AbschlussVermerk | null>> {
  const v = schema.abschlussVermerke;
  const rows = await db.select({ art: v.art, datum: v.datum, note: v.note, createdAt: v.createdAt }).from(v).where(eq(v.year, year));
  const von = (art: AbschlussVermerkArt) => {
    const row = rows.find((r) => r.art === art);
    return row ? { datum: row.datum, note: row.note, createdAt: row.createdAt } : null;
  };
  return { ebilanz: von("ebilanz"), hinterlegung: von("hinterlegung") };
}

/**
 * Vermerkt die E-Bilanz als außerhalb übermittelt bzw. die Bilanz als hinterlegt. Nur für ein abgeschlossenes Jahr einer GmbH
 * oder UG: Haben sendet die E-Bilanz erst danach, und hinterlegt wird der festgestellte Abschluss. Die E-Bilanz unter derselben
 * Sendesperre wie ihre Übermittlung, damit nicht beides zugleich geschieht; eine aus Haben gesendete braucht keinen Vermerk.
 */
export async function vermerkeAbschluss(
  actor: string,
  year: number,
  art: AbschlussVermerkArt,
  input: z.input<typeof abschlussVermerkSchema>,
  heute = today(),
): Promise<AbschlussVermerk> {
  const parsed = abschlussVermerkSchema.safeParse(input);
  if (!parsed.success) throw new AbschlussVermerkError(parsed.error.issues[0]?.message ?? "Angaben unvollständig.");
  const { datum } = parsed.data;
  const note = parsed.data.note || null;
  const firma = await loadCompany();
  const problem = abschlussVermerkProblem(year, wirtschaftsjahrDerFirma(firma, year).bis, datum, heute);
  if (problem) throw new AbschlussVermerkError(problem);
  const { rechtsform } = firma;
  const zulaessig = art === "ebilanz" ? gewinnermittlungImJahr(firma, year) === "bilanz" : isKapitalgesellschaft(rechtsform);
  if (!zulaessig) throw new AbschlussVermerkError("Einen Jahresabschluss mit Bilanz gibt es nur für GmbH und UG.");

  return underSendLock(`haben.jahreserklaerung.${art}.${year}`, "send", async () => {
    const [closed] = await db.select({ year: schema.yearClosings.year }).from(schema.yearClosings).where(eq(schema.yearClosings.year, year));
    if (!closed) throw new AbschlussVermerkError(`Das Jahr ${year} ist noch nicht abgeschlossen.`);
    if (art === "ebilanz" && (await ebilanzGesendet(year)))
      throw new AbschlussVermerkError(`Die E-Bilanz ${year} ist schon über Haben übermittelt; ein Vermerk ist nicht nötig.`);
    if ((await abschlussVermerke(year))[art]) throw new AbschlussVermerkError(`${LABEL[art]} ${year} ist schon vermerkt.`);
    return withActor(actor, async (tx) => {
      const [row] = await tx
        .insert(schema.abschlussVermerke)
        .values({ year, art, datum, note })
        .returning({ datum: schema.abschlussVermerke.datum, note: schema.abschlussVermerke.note, createdAt: schema.abschlussVermerke.createdAt });
      return row!;
    });
  });
}

/** Nimmt den Vermerk zurück; die Frist der E-Bilanz ist danach wieder offen, der Schritt im Ablauf wieder zu tun */
export async function nimmAbschlussVermerkZurueck(actor: string, year: number, art: AbschlussVermerkArt): Promise<void> {
  await underSendLock(`haben.jahreserklaerung.${art}.${year}`, "send", () =>
    withActor(actor, async (tx) => {
      const v = schema.abschlussVermerke;
      const geloescht = await tx
        .delete(v)
        .where(and(eq(v.year, year), eq(v.art, art)))
        .returning({ year: v.year });
      if (geloescht.length === 0) throw new AbschlussVermerkError(`${LABEL[art]} ${year} ist nicht vermerkt.`);
    }),
  );
}

async function ebilanzGesendet(year: number): Promise<boolean> {
  const a = schema.annualSubmissions;
  const [gesendet] = await db
    .select({ id: a.id })
    .from(a)
    .where(and(eq(a.form, "ebilanz"), eq(a.year, year), eq(a.kind, "send"), eq(a.ok, true)))
    .limit(1);
  return Boolean(gesendet);
}
