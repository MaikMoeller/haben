import { ASSET_KIND_KEYS, ASSET_KINDS, type AssetMethod, assetAccount, ertragskonto, type TaxTreatment } from "@haben/core";
import { behandlungText, mitNummer } from "../lib/konto-nummer.ts";
import { useKonten } from "../lib/use-konten.ts";
import type { SelectOption } from "./Select.tsx";

/* Einträge von Auswahllisten, die ihr Konto nennen (#4566) */

/** Steuerbehandlungen der Fremdrechnung */
export function BehandlungsOptionen({ keys, assetDisposal }: { keys: readonly TaxTreatment[]; assetDisposal: boolean }) {
  const kontenrahmen = useKonten()?.kontenrahmen ?? null;
  return keys.map((key) => (
    <option key={key} value={key}>
      {behandlungText(kontenrahmen, key, assetDisposal)}
    </option>
  ));
}

/** Steuersatz einer direkt gebuchten Einnahme; bei den Erlösen legt er das Konto fest, sonst nennt es schon die Kategorie */
export function SatzOption({ kategorie, satz, label }: { kategorie: string; satz: number; label: string }) {
  const konten = useKonten();
  return (
    <option value={satz}>
      {mitNummer(label, konten && kategorie === "erloese" ? ertragskonto({ kategorie, steuersatz: satz }, konten.kontenrahmen) : null)}
    </option>
  );
}

/** Arten einer Anlage mit dem Anlagekonto, das sich bei GWG und Sammelposten nach der Abschreibung richtet */
export function useKindOptions(method: AssetMethod): SelectOption[] {
  const konten = useKonten();
  return ASSET_KIND_KEYS.map((value) => ({
    value,
    label: mitNummer(ASSET_KINDS[value].label, konten && assetAccount(value, method, konten.kontenrahmen)),
  }));
}
