import { ART_DES_BETRIEBS_MAX, type Cents, type HinzurechnungArt, toElsterSteuernummer } from "@haben/core";
import { ElsterEingabeError, type GewStXmlInput, buildEuerXml, buildUstErklaerungXml } from "@haben/elster";
import { ZEHN_TAGE_REGEL } from "../auswertungen/index.ts";
import { PRODUKT_VERSION } from "../elster/index.ts";
import type { Betrieb } from "../kostenstellen/index.ts";
import { type loadCompany, versteuerungForYear } from "../stammdaten/index.ts";
import { artDesBetriebsLaenge } from "./erklaerung-hinweise.ts";
import type { AnnualForm, EuerYear } from "./typen.ts";
import type { UstYear } from "./ust-erklaerung.ts";

/** `betrieb`: die Anlage EÜR dieses Betriebs (#484), sonst die der Firma */
export type Checked = { company: Awaited<ReturnType<typeof loadCompany>>; data: UstYear | EuerYear; betrieb?: Betrieb | null };

/** Eigene Steuernummer und Bundesland eines Betriebs für den Vorsatz, in jedem Jahr („die Steuernummer, unter der der Betrieb geführt wird“); ohne sie gilt die der Firma */
const eigeneSteuernummer = (betrieb?: Betrieb | null) =>
  betrieb?.steuernummer && betrieb.bundesland ? { steuernummer: betrieb.steuernummer, bundesland: betrieb.bundesland } : null;

export function jahresangaben(year: number, company: Checked["company"], test: boolean, herstellerId: string, betrieb?: Betrieb | null) {
  const { steuernummer, bundesland } = eigeneSteuernummer(betrieb) ?? { steuernummer: company.steuernummer, bundesland: company.bundesland! };
  return {
    year,
    steuernummer13: toElsterSteuernummer(steuernummer, bundesland),
    bundesland,
    absender: { name: company.name, strasse: company.strasse, plz: company.plz, ort: company.ort },
    herstellerId,
    produktVersion: PRODUKT_VERSION,
    test,
  };
}

/** Die GewSt 1 A fragt nach dem vollen Aufwand je Gruppe, nicht dem daraus berechneten Finanzierungsanteil. */
export function gewstAufwand(gruppen: readonly { art: HinzurechnungArt; brutto: Cents }[]) {
  const h: GewStXmlInput["hinzurechnungen"] = { zinsen: 0, renten: 0, stilleGesellschafter: 0, beweglich: 0, elektro: 0, unbeweglich: 0, rechte: 0 };
  for (const z of gruppen) h[z.art] += z.brutto;
  return h;
}

/** Das XML der Erklärung und die Werte, die mit einem Versuch gespeichert werden */
export async function annualXml(form: AnnualForm, year: number, { company, data, betrieb }: Checked, test: boolean, herstellerId: string) {
  const common = jahresangaben(year, company, test, herstellerId, betrieb);
  let xml: string;
  let figures: Record<string, unknown>;
  if (form === "ust") {
    const ust = data as UstYear;
    // Die Erklärung geht im Folgejahr raus; maßgeblich ist die Versteuerung des Jahres, nicht die aktuelle
    xml = buildUstErklaerungXml({ ...common, versteuerung: await versteuerungForYear(year), figures: ust.figures });
    figures = { ...ust.figures, steuer: ust.steuer, abschluss: ust.abschluss };
  } else {
    const euer = data as EuerYear;
    xml = buildEuerXml({
      ...common,
      allgemein: betrieb ? betriebAllgemein(company, betrieb) : { artDesBetriebs: company.taetigkeit.trim(), einkunftsart: company.einkunftsart! },
      figures: euer.figures,
      anlagen: euer.anlagen,
      tagespauschaleAusschluss: euer.tagespauschaleAusschluss.betrag,
    });
    figures = { ...euer.figures, gewinn: euer.gewinn, anlagen: euer.anlagen, [ZEHN_TAGE_REGEL]: euer.zehnTage };
  }

  return { xml, daten: figures };
}

/**
 * Allgemeine Angaben der Anlage EÜR eines Betriebs: sein Name als Art des Betriebs, seine Einkunftsart; mit eigener Steuernummer steht
 * die der Firma als Leitsteuernummer daneben, die W-IdNr, wo bekannt (beide nimmt `buildEuerXml` erst ab EUER_BETRIEBSANGABEN_AB auf; der Vorsatz trägt die eigene Steuernummer in jedem Jahr).
 */
function betriebAllgemein(company: Checked["company"], betrieb: Betrieb) {
  // E6000017 ist im Schema E77 auf 25 Zeichen begrenzt; ERiC lehnt mehr ab. Die Tätigkeit der Firma ohne Betriebe prüft checkAnnual (taetigkeitIssues).
  if (artDesBetriebsLaenge(betrieb.name) > ART_DES_BETRIEBS_MAX)
    throw new ElsterEingabeError(`Die Art des Betriebs „${betrieb.name}“ hat mehr als ${ART_DES_BETRIEBS_MAX} Zeichen.`);
  return {
    artDesBetriebs: betrieb.name,
    einkunftsart: betrieb.einkunftsart!,
    wIdnr: betrieb.wIdnr ?? undefined,
    leitsteuernummer13: eigeneSteuernummer(betrieb) ? toElsterSteuernummer(company.steuernummer, company.bundesland!) : undefined,
  };
}
