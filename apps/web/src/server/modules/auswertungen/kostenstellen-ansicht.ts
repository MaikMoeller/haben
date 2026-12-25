import { bwaZeitraumText, gewinnermittlungImJahr, kostenstellenToCsv } from "@haben/core";
import { companyFilename } from "@haben/dokumente";
import { kostenstellenZeitraum, type KostenstellenSuche } from "../../../lib/kostenstellen-auswahl.ts";
import { loadCompany, wirtschaftsjahrEinstellung } from "../stammdaten/index.ts";
import { euerJahre, kostenstellenBericht } from "./kostenstellen-bericht.ts";

/** Die Auswertung zur Auswahl aus der Adresse, für die Seite und den Export (#3669) */
export async function kostenstellenAnsicht(suche: KostenstellenSuche, seite: number | "alle") {
  const company = await loadCompany();
  const zeitraum = kostenstellenZeitraum(suche, wirtschaftsjahrEinstellung(company));
  // Nach EÜR-Datum nur, wenn jedes Jahr des Zeitraums eine EÜR hat
  const jahre = suche.zeitraum ? await euerJahre(zeitraum.von, zeitraum.bis) : [suche.jahr];
  const euerMoeglich = (jahre.length ? jahre : [suche.jahr]).every((jahr) => gewinnermittlungImJahr(company, jahr) === "euer");
  const modus = euerMoeglich && suche.modus === "euer" ? ("euer" as const) : ("buchung" as const);
  const bericht = await kostenstellenBericht({ ...zeitraum, kost1: suche.kost1, kost2: suche.kost2, seite, modus });
  const zeitraumText = zeitraum.von && zeitraum.bis ? bwaZeitraumText({ von: zeitraum.von, bis: zeitraum.bis }) : "Alle Zeiträume";
  return { ...bericht, modus, euerMoeglich, zeitraum, zeitraumText, firma: company.name };
}

export async function kostenstellenDatei(suche: KostenstellenSuche) {
  const { zeitraum, zeitraumText, firma, ...bericht } = await kostenstellenAnsicht(suche, "alle");
  const stamm = zeitraum.von ? `${zeitraum.von}-bis-${zeitraum.bis}` : "alle";
  return {
    csv: kostenstellenToCsv({ ...bericht, firma, zeitraum: zeitraumText, kost1: suche.kost1, kost2: suche.kost2 }),
    filename: companyFilename(`Kostenstellen-${stamm}`, firma, "csv"),
  };
}
