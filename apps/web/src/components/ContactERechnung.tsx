import type { EInvoiceExemption } from "@haben/core";
import { Field } from "./Field.tsx";

const KURZ: Record<EInvoiceExemption, string> = { uebergang_2027: "2027 noch ohne E-Rechnung", kleinunternehmer: "Lieferant ist Kleinunternehmer" };

/** Der Vermerk für die Überschrift von „Weitere Angaben“ */
export const eRechnungKurz = (value: EInvoiceExemption | null) => (value ? KURZ[value] : "");

/** Vermerk am Lieferanten, mit dem der Hinweis zur E-Rechnung an seinen Belegen ausbleibt (#4058); an Buchungen ändert er nichts */
export function ContactERechnung({ value, onChange }: { value: EInvoiceExemption | null; onChange: (value: EInvoiceExemption | null) => void }) {
  return (
    <Field
      label="E-Rechnung von diesem Lieferanten"
      style={{ gridColumn: "1 / -1" }}
      hint="Warum er Rechnungen ohne E-Rechnung schicken darf. Der Hinweis an seinen Belegen bleibt dann aus, bei der Übergangsregel nur für Rechnungen aus 2027."
    >
      {(control) => (
        <select {...control} name="eInvoiceExemption" value={value ?? ""} onChange={(e) => onChange((e.target.value || null) as EInvoiceExemption | null)}>
          <option value="">nichts vermerkt</option>
          <option value="uebergang_2027">darf 2027 noch Papier oder einfaches PDF schicken</option>
          <option value="kleinunternehmer">Kleinunternehmer</option>
        </select>
      )}
    </Field>
  );
}
