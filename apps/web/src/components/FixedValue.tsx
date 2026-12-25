import { formatQuantity } from "@haben/core";

/**
 * Eine feste Menge neben den Feldern einer Position (Lieferschein, Auftragsbestätigung aus dem Angebot), mit Namen wie die
 * Felder daneben. Zahl und Einheit getrennt, damit eine lange Einheit („Kilogramm“) in der schmalen Spalte unter die Zahl
 * bricht, statt in die Spalte daneben zu laufen
 */
export function FixedValue({ label, quantity, unit }: { label: string; quantity: number; unit: string }) {
  return (
    <div className="line-cell line-fest-wert">
      <span className="line-cell-label">{label}</span>
      <span className="line-fest-zahl">
        <span>{formatQuantity(quantity)}</span> <span>{unit}</span>
      </span>
    </div>
  );
}
