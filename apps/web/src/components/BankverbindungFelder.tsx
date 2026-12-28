import { compactIban, gruppierteIban, ibanProblem, isValidBic, type KontaktBankverbindung } from "@haben/core";
import { Field } from "./Field.tsx";
import { ibanAnzeige, IbanInput } from "./IbanInput.tsx";

// Felder einer Bankverbindung am Kontakt (#915): in der Karte am Kontakt und im Dialog „Im Kontakt speichern“

export type BankWerte = Pick<KontaktBankverbindung, "iban" | "bic" | "kontoinhaber" | "bezeichnung">;

export function bankWerte(bankverbindung: Partial<BankWerte> | null): BankWerte {
  const { iban = "", bic = "", kontoinhaber = "", bezeichnung = "" } = bankverbindung ?? {};
  return { iban: ibanAnzeige(iban), bic, kontoinhaber, bezeichnung };
}

/** Wie der Server (kontaktBankverbindungenSchema): Eine gespeicherte IBAN, die nicht passt, hält das Speichern nicht auf (#914) */
export function bankFehler(werte: BankWerte, gespeicherteIban = ""): Record<"iban" | "bic", string | null> {
  const iban = compactIban(werte.iban);
  const bic = compactIban(werte.bic);
  return {
    iban: iban === "" ? "Trag die IBAN ein." : iban === compactIban(gespeicherteIban) ? null : ibanProblem(iban),
    bic: bic === "" || isValidBic(bic) ? null : "BIC hat 8 oder 11 Zeichen, etwa COBADEFFXXX.",
  };
}

/** Woran man eine Bankverbindung erkennt: ihre Bezeichnung und die IBAN */
export function BankverbindungText({ bankverbindung: { bezeichnung, iban } }: { bankverbindung: Pick<KontaktBankverbindung, "bezeichnung" | "iban"> }) {
  return (
    <>
      {bezeichnung && `${bezeichnung} · `}
      <span className="mono nowrap" translate="no">
        {gruppierteIban(iban)}
      </span>
    </>
  );
}

type FelderProps = {
  werte: BankWerte;
  onChange: (patch: Partial<BankWerte>) => void;
  error: (name: "iban" | "bic") => string | undefined;
  /** Name des Kontakts, nur für den Hinweis am Kontoinhaber; ohne einen steht der Lieferant vom Beleg in der Überweisung */
  kontaktName: string;
};

/** Alles außer der IBAN; die steht im Dialog am Beleg fest */
export function BankAngabenFelder({ werte, onChange, error, kontaktName }: FelderProps) {
  return (
    <>
      <Field label="Bezeichnung (optional)" hint="Nur für dich, etwa „Hausbank“ oder „Factoring“.">
        {(control) => <input {...control} type="text" maxLength={60} value={werte.bezeichnung} onChange={(e) => onChange({ bezeichnung: e.target.value })} />}
      </Field>
      <Field label="Kontoinhaber (optional)" hint={`Wenn das Konto nicht auf „${kontaktName}“ läuft. Der Name steht dann in der Überweisung.`}>
        {(control) => (
          <input
            {...control}
            type="text"
            maxLength={70}
            autoComplete="off"
            value={werte.kontoinhaber}
            onChange={(e) => onChange({ kontoinhaber: e.target.value })}
          />
        )}
      </Field>
      <Field label="BIC (optional)" error={error("bic")}>
        {(control) => (
          <input
            {...control}
            type="text"
            className="mono"
            maxLength={20}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            value={werte.bic}
            onChange={(e) => onChange({ bic: e.target.value.toUpperCase() })}
          />
        )}
      </Field>
    </>
  );
}

export function BankverbindungFelder(props: FelderProps) {
  const { werte, onChange, error } = props;
  return (
    <>
      <Field label="IBAN" error={error("iban")}>
        {(control) => (
          <IbanInput
            {...control}
            className="mono"
            required
            autoFocus
            placeholder="DE00 0000 0000 0000 0000 00"
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            value={werte.iban}
            onChange={(iban) => onChange({ iban })}
          />
        )}
      </Field>
      <BankAngabenFelder {...props} />
    </>
  );
}
