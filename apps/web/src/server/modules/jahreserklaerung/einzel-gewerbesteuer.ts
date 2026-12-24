import {
  type Cents,
  betriebeAktiv,
  gewerbesteuer,
  GEWST_FREIBETRAG_PERSONENGESELLSCHAFT,
  gewinnermittlungImJahr,
  gewstAusMessbetrag,
  gewstErklaerungsgruende,
  hinzurechnungAusEuer,
  hinzurechnungAusSalden,
  isEinzelunternehmen,
} from "@haben/core";
import type { z } from "zod";
import { UserError } from "../../errors.ts";
import { euerMitZinskonten } from "../auswertungen/index.ts";
import { saldenMitKonto } from "../koerperschaft/index.ts";
import { type Company, loadCompany } from "../stammdaten/index.ts";
import { euerYear } from "./annual.ts";
import { einzelBilanzgewinn } from "./bilanzgewinn.ts";
import { gewerbesteuerAngabenSchema, gewstAngabenFor, gewstAngabenSpeichern, gewstCents, lautBescheid } from "./gewerbesteuer-angaben.ts";

/*
 * Gewerbesteuer im gewerblichen Einzelunternehmen (#3638): Gewinn wie unter „Für die Einkommensteuer“ (Anlage EÜR oder
 * steuerlicher Bilanzgewinn), Hinzurechnung aus den Ausgaben der EÜR wie bei der GbR oder aus den Salden wie bei der GmbH,
 * Freibetrag für natürliche Personen (§ 11 Abs. 1 Satz 3 Nr. 1 GewStG). Dazu Messbetrag und Gewerbesteuer für die Anlage G
 * (§ 35 Abs. 1 EStG): laut Bescheid, ohne Eintrag gerechnet. Die Ermäßigung selbst rechnet Haben nicht. Die Angaben
 * stehen je Jahr in corporate_tax_inputs unter „einzelGewerbesteuer“.
 */

export const einzelGewerbesteuerAngabenSchema = gewerbesteuerAngabenSchema.extend({
  /** Festgesetzter Gewerbesteuer-Messbetrag laut Bescheid (§ 35 Abs. 1 EStG); null, solange keiner eingetragen ist */
  messbetragBescheid: gewstCents.nullable().default(null),
});

type Angaben = z.output<typeof einzelGewerbesteuerAngabenSchema>;

const SCHLUESSEL = "einzelGewerbesteuer";

const gewerblich = (company: Company) => isEinzelunternehmen(company.rechtsform) && company.einkunftsart === "gewerbe";

export async function saveEinzelGewerbesteuerAngaben(actor: string, year: number, input: z.input<typeof einzelGewerbesteuerAngabenSchema>): Promise<void> {
  const company = await loadCompany();
  if (!gewerblich(company)) throw new UserError("Die Gewerbesteuer rechnet Haben hier nur für ein Einzelunternehmen mit Gewerbebetrieb.");
  if (betriebeAktiv(company)) throw new UserError("Bei mehreren Betrieben rechnet Haben die Gewerbesteuer nicht.");
  await gewstAngabenSpeichern(actor, SCHLUESSEL, einzelGewerbesteuerAngabenSchema, year, input);
}

/** Gewinn und Hinzurechnung nach der Gewinnermittlung des Jahres; `gewinn` spart die zweite Rechnung, wenn die Seite ihn schon hat */
async function grundlage(company: Company, year: number, gewinn?: Cents) {
  if (gewinnermittlungImJahr(company, year) === "bilanz") {
    const salden = await saldenMitKonto(company, year);
    return {
      gewinn: gewinn ?? (await einzelBilanzgewinn(year)).gewinn,
      hinzurechnungen: hinzurechnungAusSalden(company.kontenrahmen, year, salden),
    };
  }
  const { euer, gebuehren, steuerzinsen } = await euerMitZinskonten(year);
  return {
    gewinn: gewinn ?? (await euerYear(year)).gewinn,
    hinzurechnungen: hinzurechnungAusEuer(company.kontenrahmen, year, euer.ausgaben, gebuehren, 0, {}, steuerzinsen),
  };
}

async function rechne(company: Company, year: number, angaben: Angaben, gewinnJahr?: Cents) {
  const { gewinn, hinzurechnungen } = await grundlage(company, year, gewinnJahr);
  const g = gewerbesteuer(gewinn, hinzurechnungen, angaben, GEWST_FREIBETRAG_PERSONENGESELLSCHAFT);
  return { gewinn, ...g, erklaerungsgruende: gewstErklaerungsgruende(g, angaben.verlustvortrag) };
}

/**
 * Werteblatt der Gewerbesteuer und Werte für die Anlage G; null, wenn das Unternehmen kein Einzelunternehmen mit
 * Gewerbebetrieb ist. Mehrere Betriebe rechnet Haben nicht: Jeder Gewerbebetrieb ist ein eigener Steuergegenstand mit eigenem
 * Gewerbeertrag und Freibetrag (§ 2 Abs. 1 GewStG, R 2.4 GewStR).
 */
export async function einzelGewerbesteuerJahr(year: number, gewinn: Cents) {
  const company = await loadCompany();
  if (!gewerblich(company)) return null;
  const leer = { mehrereBetriebe: false, angaben: null, gespeichert: false, steuer: null, anlageG: null };
  if (betriebeAktiv(company)) return { ...leer, mehrereBetriebe: true };
  const { angaben, gespeichert } = await gewstAngabenFor(SCHLUESSEL, einzelGewerbesteuerAngabenSchema, year, (jahr, a) => rechne(company, jahr, a));
  if (!angaben) return leer;
  const steuer = await rechne(company, year, angaben, gewinn);
  // Ohne Gewerbesteuerbescheid rechnet auch die Gemeinde mit dem festgesetzten Messbetrag (§ 16 Abs. 1 GewStG)
  const messbetrag = lautBescheid(angaben.messbetragBescheid, steuer.messbetrag);
  return {
    ...leer,
    angaben,
    gespeichert,
    steuer,
    anlageG: { messbetrag, gewst: lautBescheid(angaben.gewstBescheid, gewstAusMessbetrag(messbetrag.betrag, angaben.hebesatz)) },
  };
}
