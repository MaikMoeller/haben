import { assetDateIssue, ASSET_KIND_KEYS, ASSET_METHOD_KEYS, CAR_DRIVE_KEYS, inBasisPoints, inCents, inMillis } from "@haben/core";
import { z } from "zod";

const isoDate = z.iso.date();
/** Tag bis Ende 2100 wie im Formular (#3804) */
const assetDate = isoDate.superRefine((date, ctx) => {
  const message = assetDateIssue(date);
  if (message) ctx.addIssue({ code: "custom", message });
});

/** Entnahmewert netto und ob beim Kauf Vorsteuer gezogen wurde (AssetWithdrawal in @haben/core) */
const withdrawalSchema = z.object({
  value: inCents(z.number().int().min(0).max(100_000_000_00)),
  inputVat: z.boolean(),
});

/** Firmenwagen nach der Listenpreismethode (CarPrivateUse in @haben/core) */
const carPrivateUseSchema = z.object({
  listPrice: inCents(z.number().int().min(100).max(100_000_000_00)),
  drive: z.enum(CAR_DRIVE_KEYS),
  rate: inBasisPoints(z.union([z.literal(100), z.literal(50), z.literal(25)])),
  vat: z.boolean(),
  /** Batterieabschlag (CarBattery in @haben/core): Kapazität in Wh, Erstzulassung vor 2023 */
  battery: z
    .object({
      capacity: inMillis(z.number().int().min(1).max(1_000_000)),
      firstRegistrationYear: z.number().int().min(1900).max(2022),
    })
    .optional(),
});

/** Fahrrad oder E-Bike, nur Umsatzsteuer (BikePrivateUse in @haben/core, #530) */
const bikePrivateUseSchema = z.object({
  vehicle: z.literal("fahrrad"),
  listPrice: inCents(z.number().int().min(100).max(100_000_000_00)),
  vat: z.boolean(),
  withCostDeduction: z.boolean(),
});

/**
 * Anlage aus der Vorgänger-Buchhaltung übernehmen (z. B. aus dem Anlagenverzeichnis von Lexoffice).
 * Neue Anschaffungen entstehen beim Buchen eines Belegs mit Kategorie „Anlagegut“.
 */
export const assetInputSchema = z.object({
  name: z.string().trim().min(1, "Bezeichnung fehlt").max(200),
  kind: z.enum(ASSET_KIND_KEYS),
  method: z.enum(ASSET_METHOD_KEYS),
  acquisitionDate: assetDate,
  cost: inCents(z.number().int().min(1).max(100_000_000_00)),
  usefulLifeMonths: z.number().int().min(1).max(600).nullable(),
  /** Nur bei degressiv: Satz in Basispunkten; ohne Angabe der Höchstsatz */
  degressiveRate: inBasisPoints(z.number().int().min(1).max(3000)).nullable().default(null),
  /** Nur bei degressiv: ab diesem Jahr linear (§ 7 Abs. 3 EStG) */
  linearFromYear: z.number().int().min(2000).max(2200).nullable().default(null),
  /** Erinnerungswert von 1 € bis zum Abgang */
  memoValue: z.boolean().default(false),
  openingDate: assetDate,
  openingBookValue: inCents(z.number().int().min(0).max(100_000_000_00)),
  kost1Id: z.uuid().nullable().optional(),
  kost2Id: z.uuid().nullable().optional(),
  disposalDate: assetDate.nullable(),
  /** Abgang als Entnahme ins Privatvermögen (#1970), nur mit Abgangsdatum und im Einzelunternehmen */
  disposalWithdrawal: withdrawalSchema.nullable().default(null),
  /** Private Nutzung: bei Fahrzeugen nach der Listenpreismethode, bei Fahrrädern unter „Sonstige Transportmittel“ nur Umsatzsteuer */
  privateUse: z.union([bikePrivateUseSchema, carPrivateUseSchema]).nullable().default(null),
  note: z.string().max(2000),
});

export type AssetInput = z.input<typeof assetInputSchema>;

/** Was sich nach dem Anlegen noch ändern lässt */
export const assetUpdateSchema = assetInputSchema.partial().extend({
  name: z.string().trim().min(1).max(200),
  // Das Formular schickt auch gesperrte Tage mit; die Grenze prüft validateUpdatedAsset, wo sie sich noch ändern lassen (#3804)
  acquisitionDate: isoDate.optional(),
  openingDate: isoDate.optional(),
  // Ohne Vorgabe, damit eine Änderung ohne diese Felder sie nicht zurücksetzt
  degressiveRate: inBasisPoints(z.number().int().min(1).max(3000)).nullable().optional(),
  linearFromYear: z.number().int().min(2000).max(2200).nullable().optional(),
  memoValue: z.boolean().optional(),
  disposalWithdrawal: withdrawalSchema.nullable().optional(),
  privateUse: assetInputSchema.shape.privateUse.removeDefault().optional(),
  specialDepreciation: z
    .array(
      z.object({
        year: z.number().int().min(2000).max(2200),
        amount: inCents(z.number().int().positive().max(100_000_000_00)),
      }),
    )
    .max(5)
    .optional(),
});
