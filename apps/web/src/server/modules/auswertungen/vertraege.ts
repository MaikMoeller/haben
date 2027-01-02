import {
  betriebeAktiv,
  computeInvoiceTotals,
  dauerbelegKosten,
  kuendigungstermin,
  ordneBetriebeZu,
  ordneVertraege,
  vertragEndetBald,
  vertragLaeuft,
  vertragssummen,
  vertragswert,
  vorsteuerVorgabe,
  type AnteilDerPosition,
  type Cents,
  type DauerbelegBetrag,
  type Vertragssummen,
} from "@haben/core";
import { listDauerbelege } from "../belege/index.ts";
import { listBetriebe, listCostCenters } from "../kostenstellen/index.ts";
import { listRecurring } from "../rechnungen/index.ts";
import { kleinunternehmerHistory, listMarkenprofile, loadCompany } from "../stammdaten/index.ts";

/*
 * Auswertungen › Verträge (#3887): was die laufenden Vorlagen im Monat bringen und kosten. Einnahmen kommen aus aktiven
 * wiederkehrenden Rechnungen, Ausgaben aus aktiven Dauerbelegen, gleich wie sie bezahlt werden. Rechnet nur und bucht nichts.
 */

interface Vertrag {
  /** ID der Vorlage */
  id: string;
  name: string;
  recurrence: string;
  /** Je Termin; Einnahmen netto, Ausgaben ohne die abziehbare Vorsteuer */
  betrag: Cents;
  monat: Cents;
  nextDate: string;
  endDate: string | null;
  endetBald: boolean;
  /** Der nächste Kündigungstermin (#4050); null ohne Angaben zur Laufzeit */
  kuendigung: { kuendigenBis: string; vertragsende: string; erledigt: boolean } | null;
}

export interface EinnahmenVertrag extends Vertrag {
  kunde: string;
  /** Das wirksame Markenprofil: der Vorlage, sonst des Kunden, sonst das Standardprofil; null ohne Profile */
  markenprofilId: string | null;
}

export interface AusgabenVertrag extends Vertrag {
  lieferant: string;
  amounts: Pick<DauerbelegBetrag, "category">[];
  /** Brutto des Privatanteils je Termin; zählt nicht zu den Ausgaben */
  privat: Cents;
}

export interface VertragsBericht {
  summen: Vertragssummen;
  einnahmen: EinnahmenVertrag[];
  ausgaben: AusgabenVertrag[];
  /** Das Standardprofil zuerst */
  markenprofile: { id: string; name: string; isDefault: boolean }[];
}

type Laufend = Pick<Vertrag, "name" | "recurrence" | "betrag" | "nextDate" | "endDate">;

const mitMonat = <V extends Laufend>(vertrag: V, vorlage: Parameters<typeof kuendigungstermin>[0], heute: string) => ({
  ...vertrag,
  monat: vertragswert([vertrag]).monat,
  endetBald: vertragEndetBald(vertrag.endDate, heute),
  kuendigung: kuendigungstermin(vorlage, heute),
});

async function einnahmenVertraege(heute: string, standardprofil: string | null): Promise<EinnahmenVertrag[]> {
  const laufend = (await listRecurring()).filter(({ recurring }) => recurring.active && vertragLaeuft(recurring, heute));
  const vertraege = laufend.map(({ recurring: { id, name, recurrence, nextDate, endDate, ...vorlage }, contactName, contactLetterheadProfileId }) =>
    mitMonat(
      {
        id,
        name,
        kunde: contactName,
        recurrence,
        nextDate,
        endDate,
        betrag: computeInvoiceTotals(vorlage.lines, vorlage.priceMode).net,
        markenprofilId: vorlage.letterheadProfileId ?? contactLetterheadProfileId ?? standardprofil,
      },
      { ...vorlage, recurrence, nextDate, endDate },
      heute,
    ),
  );
  return ordneVertraege(vertraege, heute);
}

/** Der abziehbare Anteil je Position nach den Firmendaten von heute, bei mehreren Betrieben nach dem der Kostenstelle (#484) */
async function vorsteuerAnteile(heute: string): Promise<AnteilDerPosition> {
  const [company, kleinunternehmer] = await Promise.all([loadCompany(), kleinunternehmerHistory()]);
  const firma = { kleinunternehmer: kleinunternehmer(heute), ohneVorsteuerabzug: company.ohneVorsteuerabzug };
  if (!betriebeAktiv(company)) return () => vorsteuerVorgabe(firma, null);
  const [betriebe, kostenstellen] = await Promise.all([listBetriebe(), listCostCenters()]);
  const betriebJeKost1 = new Map(kostenstellen.map((k) => [k.id, k.betriebId]));
  return (position) => vorsteuerVorgabe(firma, ordneBetriebeZu([position], betriebJeKost1, betriebe).get(position) ?? null);
}

async function ausgabenVertraege(heute: string): Promise<AusgabenVertrag[]> {
  const [dauerbelege, anteil] = await Promise.all([listDauerbelege(), vorsteuerAnteile(heute)]);
  const vertraege = dauerbelege.flatMap(({ vorlage }) => {
    if (vorlage.status !== "aktiv" || !vertragLaeuft(vorlage, heute)) return [];
    const { betrieblich, privat } = dauerbelegKosten(vorlage, anteil);
    // Ganz privat: eine Entnahme, kein Vertrag des Betriebs
    if (betrieblich === 0 && privat !== 0) return [];
    const { id, name, supplierName: lieferant, recurrence, nextDate, endDate } = vorlage;
    const amounts = vorlage.amounts.map(({ category }) => ({ category }));
    return [mitMonat({ id, name, lieferant, recurrence, nextDate, endDate, betrag: betrieblich, privat, amounts }, vorlage, heute)];
  });
  return ordneVertraege(vertraege, heute);
}

export async function vertragsBericht(heute: string): Promise<VertragsBericht> {
  const markenprofile = (await listMarkenprofile()).map(({ id, name, isDefault }) => ({ id, name, isDefault }));
  const [einnahmen, ausgaben] = await Promise.all([einnahmenVertraege(heute, markenprofile[0]?.id ?? null), ausgabenVertraege(heute)]);
  return { summen: vertragssummen(einnahmen, ausgaben), einnahmen, ausgaben, markenprofile };
}
