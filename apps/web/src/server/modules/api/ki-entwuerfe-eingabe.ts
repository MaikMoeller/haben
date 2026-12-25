import {
  fixedRate,
  ITEM_NUMBER_MAX,
  LINE_DESCRIPTION_MAX,
  LINE_DETAIL_MAX,
  LINE_QUANTITY_MAX,
  LINE_UNIT_PRICE_MAX,
  QUOTE_LINE_KINDS,
  type TaxTreatment,
} from "@haben/core";
import { z } from "zod";
import { loadCompany } from "../stammdaten/index.ts";
import { isoDate } from "./schemas.ts";

/*
 * Eingaben der Entwurfs-Werkzeuge für KI-Assistenten (#3885, ki-entwuerfe.ts) und ihre Übersetzung in den Body der REST-API.
 * Der Assistent spricht wie in den lesenden Werkzeugen Deutsch, Euro und Prozent; geprüft wird erst dort, mit denselben
 * Schemas und Vorgaben. Was hier kein Feld hat (Bankverbindung, Zahlungsziel, Rabatt, Währung), kommt aus Haben und lässt
 * sich nur dort ändern.
 */

/**
 * Zahl aus JSON in ganzen Einheiten mit festen Nachkommastellen (Cent, Tausendstel), gelesen aus ihrer Dezimalschreibweise
 * statt mit Gleitkomma gerechnet; null, wenn sie mehr Stellen hat.
 */
export function festkomma(value: number, stellen: number): number | null {
  const match = /^(-?\d+)(?:\.(\d+))?$/.exec(String(value));
  if (!match || (match[2]?.length ?? 0) > stellen) return null;
  return Number(`${match[1]}${(match[2] ?? "").padEnd(stellen, "0")}`);
}

const dezimal = (stellen: number, message: string) => z.number().refine((value) => festkomma(value, stellen) !== null, message);

/** Prozent wie auf der Rechnung, dahinter der Satz der API in Basispunkten */
const STEUERSAETZE = { 19: 1900, 7: 700, 0: 0 } as const;

const positionFelder = {
  bezeichnung: z.string().trim().min(1).max(LINE_DESCRIPTION_MAX).describe("Was geliefert oder geleistet wird, eine Zeile"),
  beschreibung: z.string().max(LINE_DETAIL_MAX).optional().describe("Mehrzeiliger Text unter der Bezeichnung"),
  artikelnummer: z.string().max(ITEM_NUMBER_MAX).optional().describe("Nummer aus dem Werkzeug „artikel“"),
  menge: dezimal(3, "Menge mit höchstens drei Nachkommastellen")
    .refine((menge) => menge > 0 && menge <= LINE_QUANTITY_MAX / 1000, "Menge größer als 0")
    .describe("Menge, etwa 1.5"),
  einheit: z.string().trim().min(1).max(10).describe("Std., Tag, Monat, Stk., Psch., km oder eine eigene Einheit aus Haben"),
  einzelpreis: dezimal(2, "Einzelpreis in Euro mit höchstens zwei Nachkommastellen")
    .refine((preis) => Math.abs(preis) <= LINE_UNIT_PRICE_MAX / 100, "Einzelpreis zu groß")
    .describe("Einzelpreis in Euro, netto oder brutto nach „preise“; ein Nachlass als Position mit negativem Preis"),
  steuersatz: z
    .union([z.literal(19), z.literal(7), z.literal(0)])
    .optional()
    .describe("Umsatzsteuer in Prozent. Ohne Angabe wie im Editor: 19, bei Kleinunternehmern und Kunden mit fester Besteuerung (etwa Reverse Charge) 0"),
};

const positionen = z.array(z.strictObject(positionFelder)).min(1).max(200);
const angebotspositionen = z
  .array(
    z.strictObject({
      ...positionFelder,
      art: z
        .enum(QUOTE_LINE_KINDS)
        .optional()
        .describe("optional = optionale Position, alternative = Alternative zur Position direkt darüber; beide zählen nicht zur Summe"),
    }),
  )
  .min(1)
  .max(200);

const felder = {
  kundeId: z.uuid().nullable().optional().describe("ID des Kunden aus dem Werkzeug „kontakte“. Fehlt er, bleibt der Entwurf ohne Kunde"),
  datum: isoDate.optional().describe("Belegdatum JJJJ-MM-TT, Vorgabe heute"),
  leistungVon: isoDate.nullable().optional().describe("Beginn der Leistung oder der einzelne Leistungstag, JJJJ-MM-TT"),
  leistungBis: isoDate.nullable().optional().describe("Ende des Leistungszeitraums, JJJJ-MM-TT; bei einem einzelnen Tag weglassen"),
  preise: z.enum(["netto", "brutto"]).optional().describe("Ob die Einzelpreise netto oder brutto gemeint sind, Vorgabe netto"),
  kopftext: z.string().max(2000).optional().describe("Text über den Positionen; ohne Angabe der Standardtext aus Haben"),
  fusstext: z.string().max(2000).optional().describe("Text unter den Summen; ohne Angabe der Standardtext aus Haben"),
};

const gueltigBis = isoDate.optional().describe("Das Angebot gilt bis einschließlich, JJJJ-MM-TT; ohne Angabe die Frist aus Haben");

/** Vor die Kennung kommt die ID des Zugangs (36 Zeichen), zusammen höchstens die 100 Zeichen der externen Referenz */
const kennung = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^\p{Cc}]+$/u, "Kennung ohne Steuerzeichen")
  .describe(
    "Eigene, eindeutige Kennung für diesen Entwurf, etwa „wartung-musterfirma-2026-12“. Ein zweiter Aufruf mit derselben Kennung legt nichts an, sondern liefert den vorhandenen Entwurf",
  );

const id = z.uuid().describe("ID aus der Antwort beim Anlegen, auch das Ende des Links auf den Entwurf");

export const rechnungAnlegenInput = { kennung, ...felder, positionen };
export const rechnungAendernInput = { id, ...felder, positionen: positionen.optional().describe("Ersetzt alle Positionen") };
export const angebotAnlegenInput = { kennung, ...felder, gueltigBis, positionen: angebotspositionen };
export const angebotAendernInput = { id, ...felder, gueltigBis, positionen: angebotspositionen.optional().describe("Ersetzt alle Positionen") };

type Position = z.output<typeof angebotspositionen>[number];
type Entwurf = z.output<z.ZodObject<typeof felder>> & { gueltigBis?: string; positionen?: readonly Position[] };

/** Feld der REST-API und sein Name in den Werkzeugen, für den Body und für die Fehlermeldungen der API */
const API_FELDER = {
  contactId: "kundeId",
  issueDate: "datum",
  serviceFrom: "leistungVon",
  serviceTo: "leistungBis",
  validUntil: "gueltigBis",
  priceMode: "preise",
  intro: "kopftext",
  note: "fusstext",
} as const satisfies Record<string, keyof Entwurf>;

const API_POSITIONSFELDER = {
  description: "bezeichnung",
  detail: "beschreibung",
  itemNumber: "artikelnummer",
  quantity: "menge",
  unit: "einheit",
  unitPrice: "einzelpreis",
  taxRate: "steuersatz",
  kind: "art",
} as const satisfies Record<string, keyof Position>;

/** Nur genannte Felder: ein undefined im Body überschriebe die Vorgaben der API */
const genannte = (fields: Record<string, unknown>) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

/** Steuersatz einer Position ohne Angabe wie im Editor: der feste Satz der Besteuerung, sonst 19 % */
async function vorgabeSatz(treatment?: TaxTreatment): Promise<number> {
  return fixedRate(treatment ?? ((await loadCompany()).kleinunternehmer ? "kleinunternehmer" : "regulaer")) ?? STEUERSAETZE[19];
}

/** Body für POST oder PATCH der REST-API; `treatment` ist beim Ändern die Besteuerung des Entwurfs */
export async function apiBody(entwurf: Entwurf, treatment?: TaxTreatment): Promise<Record<string, unknown>> {
  const satz = entwurf.positionen && (await vorgabeSatz(treatment));
  // „leistungVon“ allein ist ein einzelner Tag, null allein leert den Zeitraum: Beim Ändern bliebe sonst das alte Ende stehen
  const einzelnerTag = entwurf.leistungVon !== undefined && entwurf.leistungBis === undefined;
  return genannte({
    ...Object.fromEntries(Object.entries(API_FELDER).map(([feld, name]) => [feld, entwurf[name]])),
    ...(einzelnerTag ? { serviceTo: null } : {}),
    lines: entwurf.positionen?.map((position) =>
      genannte({
        description: position.bezeichnung,
        detail: position.beschreibung,
        itemNumber: position.artikelnummer,
        quantity: festkomma(position.menge, 3),
        unit: position.einheit,
        unitPrice: festkomma(position.einzelpreis, 2),
        taxRate: position.steuersatz === undefined ? satz : STEUERSAETZE[position.steuersatz],
        kind: position.art,
      }),
    ),
  });
}

/** Pfad eines Fehlers der REST-API in den Worten der Werkzeuge: „lines.0.unit“ → „Position 1, einheit“ */
export function feldName(path: string): string {
  const [feld = "", index, positionsfeld = ""] = path.split(".");
  if (feld !== "lines" || index === undefined) return (API_FELDER as Record<string, string>)[feld] ?? (feld === "lines" ? "positionen" : path);
  const name = (API_POSITIONSFELDER as Record<string, string>)[positionsfeld] ?? positionsfeld;
  return [`Position ${Number(index) + 1}`, name].filter(Boolean).join(", ");
}
