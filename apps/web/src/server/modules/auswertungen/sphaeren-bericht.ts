import { sphaerenAktiv, SPHAEREN_ZUORDNUNGEN, SPHAEREN_GRUPPEN, sphaerenGruppe, type SphaerenGruppe } from "@haben/core";
import { db, type Db, type Tx } from "../../db/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { listCostCenters } from "../kostenstellen/index.ts";
import { addiere, gruppenBuchungen, guvZeilen, leereSumme } from "./kost1-bericht.ts";

/*
 * Sphärenbericht (#497): Erträge und Aufwendungen je Sphäre nach Buchungsdatum, aus dem Journal. Die Sphäre steht an der
 * KOST1-Kostenstelle, deren Kennung die Buchungszeile trägt; weil sie ab dem Anlegen fest ist, bleibt eine frühere Buchung
 * in ihrer Sphäre. Neben den vier Sphären stehen der ausdrücklich zugeordnete Sammelposten, Kennungen ohne Sphäre und Zeilen ohne KOST1.
 * Zusammen ergeben sie das Ergebnis der GuV desselben Zeitraums (Ertrag und Aufwand: kost1-bericht.ts).
 */

const GRUPPEN_NAMEN: Record<SphaerenGruppe, string> = {
  ...SPHAEREN_ZUORDNUNGEN,
  ohneSphaere: "KOST1 ohne Sphäre",
  ohneZuordnung: "Ohne Zuordnung",
};

export interface SphaerenZeitraum {
  von: string;
  bis: string;
  gruppe?: SphaerenGruppe;
  seite: number;
}

/** Ertrag, Aufwand und Ergebnis je Sphäre im Zeitraum; mit `gruppe` dazu deren Buchungszeilen */
export async function sphaerenBericht({ von, bis, gruppe, seite }: SphaerenZeitraum, q: Db | Tx = db) {
  if (!sphaerenAktiv(await loadCompany(q))) return null;
  const [zeilen, kostenstellen] = await Promise.all([guvZeilen(von, bis, q), listCostCenters(q)]);
  const sphaereJeKennung = new Map(kostenstellen.flatMap((k) => (k.dimension === "kost1" && k.sphaere ? [[k.code, k.sphaere] as const] : [])));
  const summen = new Map(SPHAEREN_GRUPPEN.map((g) => [g, leereSumme()]));
  const gesamt = leereSumme();
  const mitZeilen = new Set<SphaerenGruppe>();
  for (const zeile of zeilen) {
    const g = sphaerenGruppe(zeile.code, sphaereJeKennung);
    addiere(summen.get(g)!, zeile.art, zeile.betrag);
    addiere(gesamt, zeile.art, zeile.betrag);
    mitZeilen.add(g);
  }
  // Kennungen ohne Sphäre zeigt der Bericht nur, wenn sie gebucht sind: Bei einer Körperschaft mit Sphären sind sie die Ausnahme
  const gruppen = SPHAEREN_GRUPPEN.filter((g) => g !== "ohneSphaere" || mitZeilen.has(g)).map((g) => ({
    gruppe: g,
    name: GRUPPEN_NAMEN[g],
    ...summen.get(g)!,
  }));
  if (gruppe === undefined) return { gruppen, gesamt, buchungen: [], weitere: false };
  const passende = zeilen.filter((z) => sphaerenGruppe(z.code, sphaereJeKennung) === gruppe);
  return { gruppen, gesamt, ...(await gruppenBuchungen(von, bis, passende, seite, q)) };
}
