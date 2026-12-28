import { type Rechtsform, zinsPrivatElternDerBuchung } from "@haben/core";
import { EigenesKontoWahl, type OwnAccountChoice, passendesKonto } from "../../components/EigenesKontoWahl.tsx";

/*
 * Eigenes Zins- oder Privatkonto einer Direktbuchung ohne Kategorie (#3593), einzeln und als Teil einer Aufteilung. Welche Konten
 * passen, hängt an Buchungsart, Richtung und Rechtsform; das eigene Konto einer Kategorie steht in KategorieFelder.
 */

export interface Direktkonto {
  accounts: readonly OwnAccountChoice[];
  art: string;
  /** Mit Vorzeichen wie auf dem Konto; null, solange kein Betrag dasteht */
  amount: number | null;
  rechtsform: Rechtsform;
  /** Gewählt oder gelernt; passt es nicht mehr zur Buchungsart, zählt es nicht */
  id: string | undefined;
}

const elternkategorie = ({ art, amount, rechtsform }: Direktkonto) => (amount === null ? null : zinsPrivatElternDerBuchung(art, amount, rechtsform)) ?? "";

/** Die Wahl, soweit sie zu Buchungsart und Richtung passt: Das steht im Feld, und das wird gebucht */
export const direktkontoZumBuchen = (konto: Direktkonto): string | undefined =>
  passendesKonto(konto.accounts, elternkategorie(konto), konto.id ?? "") || undefined;

export function DirektkontoWahl({ konto, onChange }: { konto: Direktkonto; onChange: (id: string) => void }) {
  return (
    <EigenesKontoWahl
      accounts={konto.accounts}
      category={elternkategorie(konto)}
      value={direktkontoZumBuchen(konto) ?? ""}
      onChange={onChange}
      leer="Konto der Buchungsart"
      hint="Die EÜR ändert sich dadurch nicht."
      style={{ gridColumn: "1 / -1" }}
    />
  );
}
