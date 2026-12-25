import type { SammelpostenMischung } from "../../../lib/sammelposten-mischung.ts";
import { db } from "../../db/index.ts";
import { betriebeDesJahres, type JeBetrieb } from "../auswertungen/index.ts";
import { afaBuchenStand } from "../buchhaltung/index.ts";
import { gesendeteEuerWerte, iabBerichtigungNoetig, abgabeImVerlauf, type Verlauf } from "./abgaben.ts";
import { euerYearJeBetrieb } from "./euer-betriebe.ts";
import { abweichungHinweis, betriebIssues } from "./erklaerung-hinweise.ts";
import { euerIssues } from "./euer-hinweise.ts";
import { sammelpostenHinweise } from "./sammelposten-mischung.ts";
import type { Issue } from "./typen.ts";
import { erklaerteZeilen } from "./zeilenwerte.ts";

/**
 * Stand der Anlage EÜR je Betrieb für die Übersicht (#484, Stufe 3-5): Zeilen, Hinweise, Abgabe und Vermerk des Betriebs. `alle` ist der
 * eine Durchlauf der Betriebe, den die Übersicht für alle rechnet; `firmaIssues` sind die Hinweise zu Jahr und Firmendaten,
 * `mischungen` die Sammelposten neben anderer Abschreibung (#3923).
 */
export async function euerBetriebeStand(
  year: number,
  today: string,
  alle: JeBetrieb,
  history: Verlauf,
  firmaIssues: Issue[],
  mischungen: readonly SammelpostenMischung[],
) {
  // Nur die Betriebe, die für das Jahr zählen (betriebeDesJahres), bekommen eine Abgabe angeboten
  const dabei = await betriebeDesJahres(db, year, alle);
  return Promise.all(
    alle.zuordnung.betriebe
      .filter((b) => dabei.has(b.id))
      .map(async (betrieb) => {
        const data = await euerYearJeBetrieb(year, betrieb.id, alle);
        const { sent, submitted } = abgabeImVerlauf(history, "euer", betrieb.id);
        const erklaert = await erklaerteZeilen(submitted?.id ?? null);
        return {
          ...data,
          betrieb: { id: betrieb.id, name: betrieb.name, einkunftsart: betrieb.einkunftsart },
          issues: [
            ...firmaIssues,
            ...betriebIssues(betrieb),
            ...euerIssues(data, { vermerkt: submitted !== null }),
            ...sammelpostenHinweise(
              mischungen.filter((m) => m.betrieb?.id === betrieb.id),
              year,
            ),
            ...abweichungHinweis("euer", erklaert, submitted),
          ],
          sent,
          submitted,
          erklaert,
          iabBerichtigung: sent ? iabBerichtigungNoetig(await gesendeteEuerWerte(sent.id), data.figures) : false,
          // Für den Knopf am Fehler zur fehlenden AfA (#2884)
          afaBuchen: data.pendingAssets + data.pendingVehicles > 0 ? await afaBuchenStand(year, today) : null,
          ohneZuordnung: alle.je.get(betrieb.id)!.ohneZuordnung,
        };
      }),
  );
}
