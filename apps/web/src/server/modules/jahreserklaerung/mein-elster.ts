import { einzelBilanzgewinn } from "./bilanzgewinn.ts";
import { estGewinnNutzdaten, meinElsterWerte as werte, NUR_AUSLESEN, type MeinElsterWerte } from "@haben/elster";
import { gewinnermittlungImJahr, isEinzelunternehmen } from "@haben/core";
import { loadCompany } from "../stammdaten/index.ts";
import { checkAnnual, euerYear } from "./annual.ts";
import { annualXml } from "./erklaerung-xml.ts";
import { estGewinnIssues } from "./est-gewinn.ts";
import { abgabeBetrieb, euerAbgabeModus } from "./euer-abgabe-betrieb.ts";
import { AnnualError } from "./fehler.ts";
import type { AnnualForm } from "./typen.ts";

/**
 * Die Werte einer Jahreserklärung zum Ausfüllen in Mein ELSTER (Erweiterung apps/elster-helfer), gelesen aus dem XML,
 * das Haben über ERiC senden würde; dieselben Prüfungen wie beim Senden gelten. Die Hersteller-ID steht nur im
 * Transferkopf, den elsterFelder verwirft; dieses XML wird nie gesendet.
 *
 * Von der Einkommensteuer nur Anlage S bzw. G mit dem Gewinn (#2739); alles Private füllt man in Mein ELSTER selbst aus.
 */
export async function meinElsterWerte(form: AnnualForm | "est", year: number, today: string, now = new Date(), betriebId?: string): Promise<MeinElsterWerte> {
  if (form === "est") return estWerte(year, today, now);
  // Mit eingeschalteten Betrieben je Betrieb, wie die Übermittlung (#484)
  const betrieb = await abgabeBetrieb(form, year, betriebId);
  const checked = await checkAnnual(form, year, today, betrieb);
  const { xml } = await annualXml(form, year, checked, false, NUR_AUSLESEN);
  return werte(form, year, xml, now);
}

async function estWerte(year: number, today: string, now: Date): Promise<MeinElsterWerte> {
  const company = await loadCompany();
  if (!isEinzelunternehmen(company.rechtsform)) {
    throw new AnnualError(
      "Den Gewinn für Anlage S bzw. G gibt es nur im Einzelunternehmen; in einer GbR steht er in der Feststellung, eine Kapitalgesellschaft erklärt Körperschaftsteuer.",
    );
  }
  const bilanz = gewinnermittlungImJahr(company, year) === "bilanz";
  // Der Gesamtgewinn gehört mit mehreren Betrieben nicht in eine Anlage: Die Anlagen G und S je Betrieb füllt man in Mein ELSTER selbst aus (#484)
  if (!bilanz && (await euerAbgabeModus(year)).jeBetrieb) {
    throw new AnnualError("Mit mehreren Betrieben trägt die Einkommensteuer den Gewinn je Betrieb in Mein ELSTER ein; Haben kopiert ihn nicht gesammelt.");
  }
  const euer = bilanz ? await einzelBilanzgewinn(year) : await euerYear(year);
  const fehler = estGewinnIssues(company, euer, year, today).filter((i) => i.tone === "fehler");
  if (fehler.length > 0 || !company.einkunftsart) throw new AnnualError(fehler.map((i) => i.text).join(" "));
  const xml = estGewinnNutzdaten(year, { einkunftsart: company.einkunftsart, taetigkeit: company.taetigkeit, betrag: euer.gewinn });
  // Mein ELSTER schreibt Anlagen je Person mit Vor- und Nachnamen: „Anlage S (Erika Muster)“
  const a = company.taxpayer.a;
  return werte("est", year, xml, now, { personen: { A: a ? `${a.vorname} ${a.name}`.trim() : "", B: null } });
}
