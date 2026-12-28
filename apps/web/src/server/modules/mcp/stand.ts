import { dueDate, periodKey, periodLabel, previousMonthKey } from "@haben/core";
import { umsatzImMonat } from "../auswertungen/index.ts";
import { listAccounts } from "../bank/index.ts";
import { countDocuments } from "../belege/index.ts";
import { pendingDepreciation } from "../buchhaltung/index.ts";
import { loadActiveCertificate } from "../elster/index.ts";
import { listFristen, openAppealDeadlines } from "../finanzamt/index.ts";
import { invoiceSummary } from "../rechnungen/index.ts";
import { companyIssueSentences, loadCompany } from "../stammdaten/index.ts";
import { computedValues, dauerfristFor, returnsForPeriod } from "../umsatzsteuer/index.ts";
import { filingPeriod, kleinunternehmerFor } from "./voranmeldung.ts";

/*
 * Stand auf einen Blick als Zahlen: Beträge in Cent, Seiten als Pfad in Haben. Das MCP-Werkzeug uebersicht
 * (uebersicht.ts) und GET /api/v1/uebersicht (api/uebersicht.ts, #297) geben dieselben Werte aus, jedes in seiner Form.
 */

export interface Stand {
  heute: string;
  firma: string;
  /** Sätze zu fehlenden Firmendaten, leer wenn alles da ist */
  firmendatenUnvollstaendig: string[];
  /** null: Kleinunternehmer, keine Voranmeldung */
  voranmeldung: {
    bezeichnung: string;
    faellig: string;
    status: "gesendet" | "entwurf" | "nicht angelegt";
    zahllast: number;
    pfad: string;
  } | null;
  /** Zeitraum der aktuellen Voranmeldung, etwa 2026-11 oder 2026-Q4; auch für Kleinunternehmer */
  zeitraum: string;
  rechnungen: {
    offenSumme: number;
    offenAnzahl: number;
    ueberfaelligAnzahl: number;
    entwuerfe: number;
    umsatzNettoMonat: { monat: string; betrag: number };
    umsatzNettoVormonat: { monat: string; betrag: number };
  };
  belegeZuPruefen: number;
  bankumsaetzeOhneZuordnung: { konto: string; anzahl: number }[];
  afaNochNichtGebucht: { jahr: number; anlagen: number; fahrzeuge: number }[];
  einspruchsfristen: { bescheid: string; zeitraum: string; fristende: string }[];
  elsterZertifikatGueltigBis: string | null;
  /** Die nächsten fünf offenen Fristen */
  naechsteFristen: { datum: string; titel: string; pfad: string }[];
}

export async function ladeStand(today: string): Promise<Stand> {
  const period = await filingPeriod(today);
  const monat = today.slice(0, 7);
  const vormonat = previousMonthKey(today);
  const [company, returns, computed, invoices, accounts, belegeZuPruefen, afa, appeals, certificate, fristen, kleinunternehmer, umsatz, umsatzVormonat] =
    await Promise.all([
      loadCompany(),
      returnsForPeriod(period),
      computedValues(period),
      invoiceSummary(today),
      listAccounts(),
      countDocuments({ status: "neu" }),
      pendingDepreciation(today),
      openAppealDeadlines(today),
      loadActiveCertificate(),
      listFristen(today),
      kleinunternehmerFor(period),
      // Wie die Kachel der Übersicht: Erlöskonten nach Buchungsdatum, auch Buchungen ohne Rechnung in Haben
      umsatzImMonat(monat),
      umsatzImMonat(vormonat),
    ]);
  const current = returns.find((r) => r.status === "draft") ?? returns[0] ?? null;
  return {
    heute: today,
    firma: company.name,
    firmendatenUnvollstaendig: companyIssueSentences(company),
    zeitraum: periodKey(period),
    voranmeldung: kleinunternehmer
      ? null
      : {
          bezeichnung: periodLabel(period),
          faellig: dueDate(period, company.bundesland, await dauerfristFor(period.year)),
          status: current?.status === "sent" ? "gesendet" : current ? "entwurf" : "nicht angelegt",
          zahllast: current?.kz83 ?? computed.kz83,
          pfad: `/umsatzsteuer/${periodKey(period)}`,
        },
    rechnungen: {
      offenSumme: invoices.openTotal,
      offenAnzahl: invoices.openCount,
      ueberfaelligAnzahl: invoices.overdueCount,
      entwuerfe: invoices.drafts,
      umsatzNettoMonat: { monat, betrag: umsatz },
      umsatzNettoVormonat: { monat: vormonat, betrag: umsatzVormonat },
    },
    belegeZuPruefen,
    bankumsaetzeOhneZuordnung: accounts.map((a) => ({ konto: a.name, anzahl: a.openCount })),
    afaNochNichtGebucht: afa.map((a) => ({ jahr: a.year, anlagen: a.count, fahrzeuge: a.vehicles })),
    einspruchsfristen: appeals.map((a) => ({
      bescheid: a.dateibezeichnung || a.datenart,
      zeitraum: a.veranlagungszeitraum,
      fristende: a.frist!.fristende,
    })),
    elsterZertifikatGueltigBis: certificate?.validUntil ?? null,
    // Ohne Kündigungstage (#4050): Die Übersicht nennt keine Art, sie sähen darin wie Steuerfristen aus
    naechsteFristen: fristen
      .filter((f) => f.status === "offen" && f.art !== "vertrag")
      .slice(0, 5)
      .map((f) => ({ datum: f.datum, titel: f.titel, pfad: f.link })),
  };
}
