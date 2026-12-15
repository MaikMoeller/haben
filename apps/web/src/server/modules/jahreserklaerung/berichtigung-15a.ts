import { berichtigung15aSummen, BERICHTIGUNG_15A_GRUND_KEYS, inCents, KENNZAHL_GRENZE, type Berichtigung15a } from "@haben/core";
import { elsterZeichen } from "@haben/elster";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { UserError } from "../../errors.ts";

/*
 * Berichtigung des Vorsteuerabzugs nach § 15a UStG für die Umsatzsteuererklärung eines Jahres (#3144). Haben rechnet sie
 * nicht (#1810): Die Steuerberatung rechnet, hier stehen ihre Beträge, die Gründe und wofür. Eine Zeile je Jahr, änderbar;
 * jede Änderung steht im Audit-Log, was übermittelt ist, in annual_submissions. Die Art der Wirtschaftsgüter leitet die
 * Übermittlung aus den Beträgen ab (ust-erklaerung-15a.ts in @haben/elster).
 */

export class Berichtigung15aError extends UserError {}

const betrag = inCents(z.number().int().min(0, "Beträge nach § 15a sind nie negativ; zurückzuzahlende stehen in ihrer eigenen Spalte.").max(KENNZAHL_GRENZE));

export const berichtigung15aSchema = z.object({
  grundstueckeAbziehbar: betrag,
  grundstueckeZurueck: betrag,
  andereAbziehbar: betrag,
  andereZurueck: betrag,
  einmaligAbziehbar: betrag,
  einmaligZurueck: betrag,
  gruende: z.array(z.enum(BERICHTIGUNG_15A_GRUND_KEYS)).max(BERICHTIGUNG_15A_GRUND_KEYS.length),
  begruendung: z.string().trim().max(999, "Die Begründung für ELSTER hat höchstens 999 Zeichen.").nullish(),
  notiz: z.string().trim().min(10, "Bitte notieren, woher die Beträge stammen (mindestens 10 Zeichen).").max(2000, "Die Notiz ist zu lang."),
});

export type Berichtigung15aEingabe = z.infer<typeof berichtigung15aSchema>;

export interface Berichtigung15aEintrag extends Berichtigung15a {
  /** Woher die Beträge stammen, nur in Haben */
  notiz: string;
  geaendertAm: Date;
}

/** Was davon an ELSTER geht, für die Werte der Übermittlung (annual_submissions.figures): ohne Notiz und Zeitpunkt */
export function fuerElster({ notiz: _notiz, geaendertAm: _geaendertAm, ...berichtigung }: Berichtigung15aEintrag): Berichtigung15a {
  return berichtigung;
}

/** Die Eingabe des Jahres, null ohne Eintrag */
export async function ladeBerichtigung15a(year: number): Promise<Berichtigung15aEintrag | null> {
  const [row] = await db.select().from(schema.inputTaxAdjustments).where(eq(schema.inputTaxAdjustments.year, year));
  if (!row) return null;
  return {
    grundstueckeAbziehbar: row.realEstateDeductible,
    grundstueckeZurueck: row.realEstateRepayable,
    andereAbziehbar: row.otherDeductible,
    andereZurueck: row.otherRepayable,
    einmaligAbziehbar: row.singleUseDeductible,
    einmaligZurueck: row.singleUseRepayable,
    gruende: row.reasons,
    begruendung: row.otherReason,
    notiz: row.note,
    geaendertAm: row.updatedAt,
  };
}

/** Was die Übermittlung ablehnen oder ELSTER als Hinweis melden würde, als Text; sonst null */
function problem(e: Berichtigung15aEingabe): string | null {
  const { abziehbar, zurueck } = berichtigung15aSummen(e);
  if (abziehbar === 0 && zurueck === 0) return "Trag mindestens einen Betrag ein. Ohne Berichtigung löschst du den Eintrag.";
  // Ohne Grund meldet ELSTER einen Hinweis (USt_30931), mit „andere Gründe“ (in Haben „Andere Nutzungsänderung“) ohne Begründung ebenso (USt_30935)
  if (e.gruende.length === 0) return "Wähle mindestens einen Grund für die Berichtigung.";
  if (e.gruende.includes("andere") && !e.begruendung) return "Bei „Andere Nutzungsänderung“ gehört die Begründung für das Finanzamt dazu.";
  return null;
}

/** Legt die Eingabe des Jahres an oder ändert sie */
export async function speichereBerichtigung15a(actor: string, year: number, eingabe: Berichtigung15aEingabe): Promise<void> {
  const fehler = problem(eingabe);
  if (fehler) throw new Berichtigung15aError(fehler);
  // Die Begründung geht nur mit „andere Gründe“ an ELSTER (USt_30936): im Zeichensatz der Erklärung und ohne Zeilenumbruch
  // (E3008402), so gespeichert, wie sie gesendet wird
  const text = eingabe.begruendung?.replace(/\s+/g, " ").trim();
  const begruendung = eingabe.gruende.includes("andere") && text ? elsterZeichen(text, "Begründung") : null;
  const werte = {
    realEstateDeductible: eingabe.grundstueckeAbziehbar,
    realEstateRepayable: eingabe.grundstueckeZurueck,
    otherDeductible: eingabe.andereAbziehbar,
    otherRepayable: eingabe.andereZurueck,
    singleUseDeductible: eingabe.einmaligAbziehbar,
    singleUseRepayable: eingabe.einmaligZurueck,
    // In der Reihenfolge des Vordrucks, jeder Grund einmal
    reasons: BERICHTIGUNG_15A_GRUND_KEYS.filter((g) => eingabe.gruende.includes(g)),
    otherReason: begruendung,
    note: eingabe.notiz,
    updatedAt: new Date(),
  };
  await withActor(actor, (tx) =>
    tx
      .insert(schema.inputTaxAdjustments)
      .values({ year, ...werte })
      .onConflictDoUpdate({ target: schema.inputTaxAdjustments.year, set: werte }),
  );
}

/** Entfernt die Eingabe des Jahres; ohne Eintrag geschieht nichts */
export async function loescheBerichtigung15a(actor: string, year: number): Promise<void> {
  await withActor(actor, (tx) => tx.delete(schema.inputTaxAdjustments).where(eq(schema.inputTaxAdjustments.year, year)));
}
