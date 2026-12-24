import { type Gewerbesteuer, HOECHSTER_HEBESATZ, inCents, inProzent, mindestHebesatz } from "@haben/core";
import { z } from "zod";
import { UserError } from "../../errors.ts";
import { type GewerbesteuerSchluessel, gewerbesteuerGespeichert, gewerbesteuerSpeichern } from "../koerperschaft/index.ts";

/*
 * Angaben zur Gewerbesteuer je Jahr, gemeinsam für die gewerbliche GbR (#2542) und das gewerbliche Einzelunternehmen (#3638):
 * prüfen, speichern und ohne Eintrag aus dem Vorjahr vorschlagen. Verschieden sind Gewinn, Hinzurechnung und was die Bescheide
 * noch liefern; das steht in gbr-gewerbesteuer.ts und einzel-gewerbesteuer.ts.
 */

export const gewstCents = inCents(
  z.number("Betrag fehlt.").int("Betrag in ganzen Cent.").min(0, "Betrag nicht negativ.").max(100_000_000_000, "Betrag zu groß."),
);

export const gewerbesteuerAngabenSchema = z.object({
  hebesatz: inProzent(z.number("Hebesatz fehlt.").int("Hebesatz in ganzen Prozent.").max(HOECHSTER_HEBESATZ, "Hebesatz bitte prüfen.")),
  verlustvortrag: gewstCents,
  kuerzungen: gewstCents,
  /** Tatsächlich zu zahlende Gewerbesteuer laut Bescheid (§ 35 Abs. 1 und Abs. 2 Satz 1 EStG); null, solange keiner eingetragen ist */
  gewstBescheid: gewstCents.nullable().default(null),
});

type Grundangaben = z.output<typeof gewerbesteuerAngabenSchema>;
type Schema<A extends Grundangaben> = z.ZodType<A>;

/** Gespeicherte Angaben des Jahres, ohne Vorschlag */
export async function gewstGespeichert<A extends Grundangaben>(schluessel: GewerbesteuerSchluessel, schema: Schema<A>, year: number): Promise<A | null> {
  const parsed = schema.safeParse(await gewerbesteuerGespeichert(schluessel, year));
  return parsed.success ? parsed.data : null;
}

export async function gewstAngabenSpeichern<A extends Grundangaben>(
  actor: string,
  schluessel: GewerbesteuerSchluessel,
  schema: Schema<A>,
  year: number,
  input: unknown,
): Promise<void> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new UserError(parsed.error.issues[0]?.message ?? "Eingabe ungültig.");
  const mindest = mindestHebesatz(year);
  if (parsed.data.hebesatz < mindest) throw new UserError(`Der Hebesatz beträgt ${year} mindestens ${mindest} %.`);
  await gewerbesteuerSpeichern(actor, schluessel, year, parsed.data);
}

/**
 * Angaben des Jahres: gespeichert, sonst aus dem Vorjahr fortgeschrieben (derselbe Hebesatz, mindestens der Mindesthebesatz,
 * der Verlustvortrag nach der Rechnung des Vorjahres, keine Kürzungen und keine Werte laut Bescheid), sonst keine.
 */
export async function gewstAngabenFor<A extends Grundangaben>(
  schluessel: GewerbesteuerSchluessel,
  schema: Schema<A>,
  year: number,
  rechne: (year: number, angaben: A) => Promise<Pick<Gewerbesteuer, "verlustvortrag">>,
): Promise<{ angaben: A | null; gespeichert: boolean }> {
  const stored = await gewstGespeichert(schluessel, schema, year);
  if (stored) return { angaben: stored, gespeichert: true };
  const vorjahr = await gewstGespeichert(schluessel, schema, year - 1);
  if (!vorjahr) return { angaben: null, gespeichert: false };
  const v = await rechne(year - 1, vorjahr);
  const hebesatz = Math.max(vorjahr.hebesatz, mindestHebesatz(year));
  return { angaben: schema.parse({ hebesatz, verlustvortrag: v.verlustvortrag, kuerzungen: 0 }), gespeichert: false };
}

/** Betrag laut Bescheid, ohne Eintrag laut dieser Rechnung (§ 35 EStG: festgesetzter Messbetrag, tatsächlich zu zahlende Gewerbesteuer) */
export function lautBescheid(bescheid: number | null, rechnung: number) {
  return bescheid === null ? { betrag: rechnung, laut: "rechnung" as const } : { betrag: bescheid, laut: "bescheid" as const };
}
