import { gruppierteIban } from "@haben/core";
import { Field } from "./Field.tsx";
import { Select } from "./Select.tsx";

/** Weiteres Zahlungskonto zur Auswahl in Rechnung, Angebot und Kontakt (#1887) */
export interface BankverbindungOption {
  id: string;
  bezeichnung: string;
  iban: string;
}

/**
 * IBAN, für die „Standard“ steht (#245): Ohne Wahl am Beleg gilt das Zahlungskonto des Markenprofils, sonst das aus den
 * Firmendaten (draftSeller in invoice-document.ts). Ohne gewähltes Profil das Standardprofil.
 */
export function standardIbanFuer(
  standardIban: string,
  bankverbindungen: readonly BankverbindungOption[],
  markenprofile: readonly { id: string; isDefault: boolean; bankverbindungId: string | null }[],
  profilId: string,
): string {
  const profil = markenprofile.find((p) => p.id === profilId) ?? markenprofile.find((p) => p.isDefault);
  return bankverbindungen.find((b) => b.id === profil?.bankverbindungId)?.iban ?? standardIban;
}

/**
 * Auswahl des eigenen Zahlungskontos; steht nur da, wenn es weitere gibt (Einstellungen › Firma). Leer = Standard, das
 * Konto aus standardIbanFuer. Der Name sagt „Zahlungskonto“, nicht „Bankverbindung“: Am Kontakt steht schon die IBAN des Kunden.
 */
export function BankverbindungField({
  label,
  bankverbindungen,
  standardIban,
  value,
  disabled,
  hint,
  name,
  onChange,
}: {
  /** „Zahlungskonto“ im Beleg, „Bevorzugtes Zahlungskonto“ am Kontakt */
  label: string;
  bankverbindungen: readonly BankverbindungOption[];
  standardIban: string;
  value: string;
  disabled: boolean;
  hint: string;
  /** Im Formular, das über FormData speichert (Kontakt) */
  name?: string;
  onChange: (id: string) => void;
}) {
  if (bankverbindungen.length === 0) return null;
  return (
    <Field label={label} hint={hint} style={{ gridColumn: "1 / -1" }}>
      {(control) => (
        <>
          <Select
            {...control}
            value={value}
            options={[
              // Geschlossen mit IBAN, damit man das Konto ohne Aufklappen erkennt
              {
                value: "",
                label: "Standard",
                ...(standardIban ? { description: gruppierteIban(standardIban), closedLabel: `Standard (${gruppierteIban(standardIban)})` } : {}),
              },
              ...bankverbindungen.map((b) => ({
                value: b.id,
                label: b.bezeichnung,
                description: gruppierteIban(b.iban),
                closedLabel: `${b.bezeichnung} (${gruppierteIban(b.iban)})`,
              })),
            ]}
            disabled={disabled}
            onChange={onChange}
          />
          {/* Im Kontaktformular liest FormData den Wert */}
          {name && <input type="hidden" name={name} value={value} />}
        </>
      )}
    </Field>
  );
}
