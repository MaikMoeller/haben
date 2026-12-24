import { useId } from "react";
import { kostenstellenAngaben } from "../lib/kostenstellen-angaben.ts";
import { BankKostenstellenWahl } from "../routes/_app/-bank-kostenstellen.tsx";
import type { KostenstellenWahlwert } from "./KostenstelleWahl.tsx";

/** KOST1 und KOST2 der ganzen Rechnung (#3806); null = ohne Kostenstelle */
export type ForeignCostCenters = { kost1Id: string | null; kost2Id: string | null };

/** Für die Rückfrage im Formular, beide Felder mit Komma getrennt */
export const kostenstellenText = (kostenstellen: readonly KostenstellenWahlwert[], value: ForeignCostCenters): string =>
  kostenstellenAngaben(kostenstellen, value).join(", ");

/** Abschnitt „Kostenstellen“ im Formular zum Übernehmen; ohne offene Kostenstellen steht er nicht da */
export function ForeignInvoiceCostCenters({
  kostenstellen,
  value,
  onChange,
}: {
  kostenstellen: readonly KostenstellenWahlwert[];
  value: ForeignCostCenters;
  onChange: (value: ForeignCostCenters) => void;
}) {
  const hinweisId = useId();
  // Ohne offene Kostenstellen gibt es nichts zu wählen
  if (!kostenstellen.some((k) => !k.archivedAt)) return null;
  return (
    <section className="form-section" aria-labelledby="fremdrechnung-kostenstellen">
      <h3 id="fremdrechnung-kostenstellen">Kostenstellen</h3>
      <p id={hinweisId} className="field-hint">
        Gelten für die ganze Rechnung und lassen sich nach dem Übernehmen nicht mehr ändern.
      </p>
      <BankKostenstellenWahl
        kostenstellen={kostenstellen}
        wert={value}
        describedBy={hinweisId}
        onChange={(wahl) => onChange({ ...value, ...wahl })}
        // Nur mit eingeschalteten Sphären sagt eine KOST1, wohin sie zählt
        kost1Pflicht={kostenstellen.some((k) => k.sphaerenText)}
      />
    </section>
  );
}
