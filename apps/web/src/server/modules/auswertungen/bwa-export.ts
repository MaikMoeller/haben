import {
  bwaToCsv,
  form43Nachweis,
  kalenderjahr,
  kleinunternehmerImZeitraum,
  unvollstaendigText,
  zeitraumImDateinamen,
  type BwaExport,
  type BwaNachweisZeile,
  type Form43Anteil,
  type Vergleich,
  type Zeitraum,
} from "@haben/core";
import { buildBwaPdf, companyFilename } from "@haben/dokumente";
import { db, type Db, type Tx } from "../../db/index.ts";
import { accountName } from "../buchhaltung/index.ts";
import { refreshOwnAccountNames } from "../eigene-konten/index.ts";
import { kleinunternehmerStand, loadCompany, versteuerungForYear } from "../stammdaten/index.ts";
import { bwaBerichtMitAnteilen } from "./bwa.ts";
import { bwaForm01Nachweis } from "./bwa-form01.ts";

/*
 * Export der BWA (#1635) als CSV oder PDF: dieselbe Auswertung wie die Seite (bwaBericht) mit Kopf und Kontennachweis für den
 * gewählten Zeitraum. Form 43 bildet den Nachweis aus den Anteilen mit den Konten ihrer Buchungszeilen, Form 01 aus den Salden.
 */

export interface BwaAuswahl {
  zeitraum: Zeitraum;
  vergleich: Vergleich;
  /** „Leere Zeilen anzeigen“ */
  leer: boolean;
}

/** Was in CSV und PDF steht */
export async function bwaExport({ zeitraum, vergleich, leer }: BwaAuswahl, heute: string, q: Db | Tx = db): Promise<BwaExport> {
  const { bericht, anteile } = await bwaBerichtMitAnteilen(zeitraum, vergleich, q, heute);
  const company = await loadCompany(q);
  const nachweis = anteile ? await form43Konten(anteile, zeitraum, q) : await bwaForm01Nachweis(zeitraum, q);
  return {
    form: bericht.kapitalgesellschaft ? "form01" : "form43",
    firma: company.name,
    kontenrahmen: company.kontenrahmen,
    // Die Versteuerung des Kalenderjahres, in dem der Zeitraum endet: Umsatzsteuer rechnet im Kalenderjahr (§ 16 Abs. 1
    // Satz 2 UStG), gewechselt wird nur zum Jahreswechsel
    versteuerung: await versteuerungForYear(kalenderjahr(zeitraum.bis), q),
    kleinunternehmer: kleinunternehmerImZeitraum(await kleinunternehmerStand(q), zeitraum),
    zeitraum,
    kumuliert: bericht.kumuliert,
    vergleichArt: vergleich,
    vergleich: bericht.vergleich,
    vergleichKumuliert: bericht.vergleichKumuliert,
    vergleichHinweise: [...(bericht.vergleichHinweis ? [bericht.vergleichHinweis] : []), ...(bericht.plan?.hinweise ?? [])],
    planHerkunft: bericht.plan?.herkunft ?? {},
    stand: heute,
    zeilen: bericht.zeilen,
    leer,
    kennzahlen: { zeitraum: bericht.kennzahlen.zeitraum, vergleich: bericht.kennzahlen.vergleich },
    unvollstaendig: bericht.unvollstaendig.hinweise.map((h) => unvollstaendigText(h, zeitraum)),
    afaAnteilig: bericht.afaAnteilig,
    nachweis,
  };
}

/** Nachweis der Form 43 aus den Anteilen des Berichts mit den Namen der Konten, auch der eigenen */
async function form43Konten(anteile: readonly Form43Anteil[], zeitraum: Zeitraum, q: Db | Tx): Promise<BwaNachweisZeile[]> {
  await refreshOwnAccountNames(q);
  return form43Nachweis(anteile, zeitraum, accountName);
}

export type BwaDatei = { format: "csv"; csv: string; filename: string } | { format: "pdf"; pdf: Uint8Array; filename: string };

export async function bwaDatei(auswahl: BwaAuswahl, format: "csv" | "pdf", heute: string, q: Db | Tx = db): Promise<BwaDatei> {
  const e = await bwaExport(auswahl, heute, q);
  // „BWA-2026-Q1-Muster-GmbH.pdf“ (#2535); der Vergleich steht nicht darin
  const filename = companyFilename(`BWA-${zeitraumImDateinamen(auswahl.zeitraum)}`, e.firma, format);
  if (format === "csv") return { format, csv: bwaToCsv(e), filename };
  return { format, pdf: await buildBwaPdf(e), filename };
}
