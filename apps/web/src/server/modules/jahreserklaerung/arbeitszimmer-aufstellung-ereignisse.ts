import type { Kontenrahmen } from "@haben/core";
import type { Db, Tx } from "../../db/index.ts";
import { euerAusJournal } from "../auswertungen/index.ts";

/** Ein Ereignis aus dem EÜR-Lauf: eine Zahlung, ein Zahlungsstorno, eine Verrechnung oder eine direkt gebuchte Zeile */
export interface Ereignis {
  /** Buchungs-ID oder bei einer Verrechnung die ID der Verrechnungszeile (`document_settlements.id`) */
  id: string;
  date: string;
  sourceType: string;
  sourceId: string;
  kontenrahmen: Kontenrahmen;
  documentId: string | null;
  /** Aufwand für das Arbeitszimmer in der Anlage EÜR */
  arbeitszimmer: number;
  /** Ankunftsreihenfolge im EÜR-Lauf, bricht Gleichstand am selben Tag */
  reihenfolge: number;
}

/** Ereignisse eines Jahres aus dem EÜR-Lauf: Zahlungen, Verrechnungen und direkt gebuchte Zeilen mit Wirkung auf das Arbeitszimmer */
export async function ereignisseDesJahres(year: number, q: Db | Tx): Promise<Ereignis[]> {
  const ereignisse: Ereignis[] = [];
  await euerAusJournal(year, q, false, (b, wirkung) => {
    const az = wirkung.zeilen["ausgabe:arbeitszimmer"] ?? 0;
    if (b.documentId === null) {
      // Direkt gebuchte Zeile: sourceType document (privat bezahlt, Kasse) oder eine Buchung ohne Beleg (manuell, Import).
      // Die Pauschale steht auf demselben Konto, ist aber kein Aufwand; Ziel-Belege (~Belegbuchung auf Ziel) liefern eine
      // leere Wirkung und fallen hier ebenfalls weg.
      if (b.invoiceId !== null || b.sourceType === "verrechnung" || az === 0) return;
      if (b.sourceType !== "document" && b.sourceType !== "manuell" && b.sourceType !== "import" && b.sourceType !== "kasse") return;
    }
    // Ziel-Beleg-Belegbuchung ist kein Zahlungsereignis: Liegt die Belegzahlung eines privat bezahlten Belegs an einem
    // anderen Tag als die Buchung, setzt der EÜR-Lauf `zielVon` auf den Beleg (euerAusJournal), und die Buchung
    // trägt dieselbe documentId wie die Zahlung. In `zielBelege` zählte sie sonst als Gegenzeile. Normale Bank-Belege
    // fallen schon über `az === 0` heraus; echte Zahlungen mit `az === 0` bleiben.
    if (b.documentId !== null && b.sourceType === "document") return;
    ereignisse.push({
      id: b.id,
      date: b.date,
      sourceType: b.sourceType,
      sourceId: b.sourceId,
      kontenrahmen: b.kontenrahmen,
      documentId: b.documentId,
      arbeitszimmer: az,
      reihenfolge: ereignisse.length,
    });
  });
  return ereignisse;
}
