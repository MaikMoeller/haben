import { formatTaxRate } from "@haben/core";
import { type RefObject, useEffect, useState } from "react";
import { BelegVorschau } from "../../../components/BelegVorschau.tsx";
import { Field } from "../../../components/Field.tsx";
import { Select } from "../../../components/Select.tsx";
import type { BelegFormApi } from "./-beleg-aktionen.tsx";
import type { Detail } from "./-beleg-vorschau.tsx";
import { gewaehltesZiel, type WortZiel } from "./-beleg-wort.ts";

/**
 * Die Vorschau eines offenen PDF-Belegs: Ein angeklicktes oder mit der Tastatur gewähltes Wort wandert in das Feld, das über den Seiten gewählt ist (#2289).
 * `saetze` sind die Steuersätze des Formulars; nur für sie gibt es ein Feld „Umsatzsteuer laut Beleg“.
 * Gesperrte Belege zeigen die Vorschau ohne Wahl.
 */
export function BelegWortVorschau({ beleg, saetze, api }: { beleg: Detail["document"]; saetze: readonly number[]; api: RefObject<BelegFormApi | null> }) {
  const [gewaehlt, setZiel] = useState<WortZiel>("nummer");
  const [stand, setStand] = useState<string | null>(null);
  const optionen = [
    { value: "lieferant", label: "Rechnungssteller" },
    { value: "nummer", label: "Rechnungsnummer" },
    { value: "datum", label: "Belegdatum" },
    { value: "gesamt", label: "Gesamt laut Beleg" },
    ...saetze.map((satz) => ({ value: `satz:${satz}`, label: `Umsatzsteuer ${formatTaxRate(satz)} laut Beleg` })),
  ];
  // Verschwindet der gewählte Satz, gilt die Rechnungsnummer, dauerhaft; der Effekt übernimmt den Rückfall
  const ziel = gewaehltesZiel(gewaehlt, saetze);
  useEffect(() => {
    if (ziel !== gewaehlt) setZiel(ziel);
  }, [ziel, gewaehlt]);
  if (beleg.mimeType !== "application/pdf") return <BelegVorschau beleg={beleg} />;
  const bezeichnung = optionen.find((o) => o.value === ziel)?.label ?? "das Feld";

  return (
    <BelegVorschau
      beleg={beleg}
      onWort={(wort) => {
        const eingetragen = api.current?.einfuegen(ziel, wort.text) ?? false;
        setStand(eingetragen ? `„${wort.text}“ steht in ${bezeichnung}.` : `„${wort.text}“ lässt sich in ${bezeichnung} nicht übernehmen.`);
      }}
      wahl={
        <div className="beleg-wort-wahl">
          <Field label="Wort übernehmen in">
            {(control) => <Select {...control} value={ziel} options={optionen} onChange={(next) => setZiel(next as WortZiel)} />}
          </Field>
          <p className="small muted" role="status">
            {stand}
          </p>
        </div>
      }
    />
  );
}
