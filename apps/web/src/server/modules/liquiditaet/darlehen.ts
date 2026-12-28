import { darlehensPosten, darlehensZinsanteile, type LiquiditaetsPosten, type PlanDeckung } from "@haben/core";
import { darlehenZahlungen } from "../bank/index.ts";
import type { Kontext } from "./kontext.ts";

/*
 * Darlehensraten (#1381): Haben kennt am Darlehen keine Rate; der Kern schreibt die im Bankabgleich zugeordneten Tilgungen
 * und Zinsen fort (liquiditaet-darlehen.ts). Ein Darlehen mit Bestand, aber ohne zugeordnete Rate bringt einen Hinweis.
 * Die Posten tragen keine Umsatzsteuer: Kreditgewährung ist steuerfrei (§ 4 Nr. 8 Buchst. a UStG).
 * `zinsen` nennt den Zinsanteil der Raten: So viel vom geplanten Zinsaufwand ist damit gedeckt (#3933).
 */
export async function darlehenPosten(k: Kontext): Promise<{ posten: LiquiditaetsPosten[]; zinsen: PlanDeckung[]; hinweise: string[] }> {
  const { heute, bis, bundesland, bankdatenAb } = k;
  const eingaben = (await darlehenZahlungen()).map((darlehen) => ({ darlehen, heute, bis, bundesland, bankdatenAb }));
  const ergebnisse = eingaben.map(darlehensPosten);
  return {
    posten: ergebnisse.flatMap((e) => e.posten),
    zinsen: eingaben.flatMap((e) => darlehensZinsanteile(e).map((zins) => ({ kostenart: "zinsaufwand" as const, vertrag: e.darlehen.id, ...zins }))),
    hinweise: ergebnisse.flatMap((e) => (e.hinweis ? [e.hinweis] : [])),
  };
}
