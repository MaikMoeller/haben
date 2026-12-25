import { type BasisPoints, inBasisPoints, RUECKLAGE_SATZ_MAX } from "@haben/core";
import { isValidIdnr } from "@haben/elster";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { loadCompany } from "./company.ts";
import { withActor } from "../../db/actor.ts";
import { schema } from "../../db/index.ts";
import type { TaxpayerData } from "../../db/schema.ts";

const isoDate = z.iso.date("Gültiges Datum im Format JJJJ-MM-TT");

export const personSchema = z.object({
  idnr: z
    .string()
    .trim()
    .transform((v) => v.replace(/\s+/g, ""))
    .refine(isValidIdnr, "Die Identifikationsnummer ist ungültig (11 Ziffern mit Prüfziffer)"),
  anrede: z.enum(["Herrn", "Frau"]),
  vorname: z.string().trim().min(1, "Vorname fehlt").max(100),
  name: z.string().trim().min(1, "Name fehlt").max(100),
  geburtsdatum: isoDate,
});

export const taxpayerSchema = z.object({
  a: personSchema.optional(),
  /** Keine Einkommensteuer-Vorauszahlungen festgesetzt (#1240) */
  keineVorauszahlungen: z.boolean().optional(),
});

export type TaxpayerInput = z.input<typeof taxpayerSchema>;

export const ruecklageSatzSchema = inBasisPoints(z.number().int().min(0).max(RUECKLAGE_SATZ_MAX));

/** Alles aus einer Einstellungsdatei, auch was nicht im Formular „Persönliche Angaben“ steht */
export const taxpayerUebernahmeSchema = taxpayerSchema.extend({
  // Fehlt in Dateien vor Version 45
  ruecklageSatz: ruecklageSatzSchema.optional(),
});

export async function loadTaxpayer(): Promise<TaxpayerData> {
  return (await loadCompany()).taxpayer;
}

async function aendern(actor: string, neu: (alt: TaxpayerData) => TaxpayerData): Promise<TaxpayerData> {
  await loadCompany();
  return withActor(actor, async (tx) => {
    const [firma] = await tx.select({ taxpayer: schema.company.taxpayer }).from(schema.company).where(eq(schema.company.id, 1)).for("update");
    const taxpayer = neu(firma!.taxpayer);
    await tx.update(schema.company).set({ taxpayer, updatedAt: new Date() }).where(eq(schema.company.id, 1));
    return taxpayer;
  });
}

/** Persönliche Angaben aus den Einstellungen; der Satz der Steuer-Rücklage hat sein eigenes Feld und bleibt stehen */
export async function saveTaxpayer(actor: string, input: TaxpayerInput): Promise<TaxpayerData> {
  const data = taxpayerSchema.parse(input);
  return aendern(actor, ({ ruecklageSatz }) => ({ ...data, ...(ruecklageSatz === undefined ? {} : { ruecklageSatz }) }));
}

/** Eigener Prozentsatz vom Gewinn für die Steuer-Rücklage (#1629) in Basispunkten; null = keiner */
export async function setRuecklageSatz(actor: string, satz: BasisPoints | null): Promise<void> {
  await aendern(actor, ({ ruecklageSatz: _, ...rest }) => (satz === null ? rest : { ...rest, ruecklageSatz: satz }));
}
