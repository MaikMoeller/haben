import { KUNDEN_STATUS_LABEL, toCsv, zeitraumImDateinamen, type Zeitraum } from "@haben/core";
import { companyFilename } from "@haben/dokumente";
import { gezeigteKunden, type KundenFilter } from "../../../lib/kunden-auswahl.ts";
import { db, type Db, type Tx } from "../../db/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { kundenBericht, type KundenZeile } from "./kunden.ts";

/* Export von Auswertungen › Kunden (#3181) als CSV: dieselben Zeilen in derselben Reihenfolge wie die Tabelle der Seite */

const KOPF = [
  "Kunde",
  "Umsatz netto",
  "Anteil in %",
  "Vorjahreszeitraum netto",
  "Rechnungen",
  "Zahlung nach Tagen",
  "Tage über Fälligkeit",
  "Pünktlich in %",
  "Mahnungen",
  "Ausgebuchte Rechnungen",
  "Ausgebucht",
  "Status",
  "Letzte Rechnung",
];

/** Ganze Tage als Zahl für `toCsv`, das Hundertstel erwartet: Als Text bekäme „-7“ den Schutz vor Formeln und wäre keine Zahl */
const tage = (anzahl: number) => anzahl * 100;

const zeile = (z: KundenZeile) => [
  z.name,
  z.netto,
  z.anteilBp,
  z.vorjahrNetto,
  String(z.anzahlRechnungen),
  z.dauer ? tage(z.dauer.durchschnittBisZahlung) : "",
  z.dauer ? tage(z.dauer.durchschnittUeberFaelligkeit) : "",
  z.dauer ? z.dauer.puenktlichBp : "",
  String(z.mahnungen),
  String(z.ausgebucht.anzahl),
  z.ausgebucht.betrag,
  KUNDEN_STATUS_LABEL[z.status],
  z.letzteRechnung ?? "",
];

export async function kundenDatei(
  { zeitraum, schwelle }: { zeitraum: Zeitraum; schwelle: number },
  filter: KundenFilter,
  heute: string,
  q: Db | Tx = db,
): Promise<{ csv: string; filename: string }> {
  const { zeilen } = await kundenBericht(zeitraum, heute, schwelle, q);
  const { name: firma } = await loadCompany(q);
  return {
    csv: toCsv([KOPF, ...gezeigteKunden(zeilen, filter).map(zeile)]),
    filename: companyFilename(`Kunden-${zeitraumImDateinamen(zeitraum)}`, firma, "csv"),
  };
}
