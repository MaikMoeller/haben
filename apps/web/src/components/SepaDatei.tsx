import { DatumFeld } from "./DatumFeld.tsx";
import { Field } from "./Field.tsx";

/* Was die Überweisung von Belegen und die von Lohnabrechnungen (#2889) gemeinsam zeigen */

/** IBAN in Vierergruppen, wie sie auf Rechnungen steht */
export const groupedIban = (iban: string) => iban.replace(/(.{4})/g, "$1 ").trim();

/** Lädt die erzeugte Datei herunter, ohne die Seite zu verlassen */
export function ladeUeberweisung(id: string, filename: string) {
  const link = document.createElement("a");
  link.href = `/api/ueberweisung/${id}`;
  link.download = filename;
  link.click();
}

/** Auftraggeberkonto (Formularfeld `account`) und Ausführungsdatum */
export function KontoUndDatum(props: {
  accounts: { id: string; name: string; iban: string; purpose: string }[];
  today: string;
  executionDate: string;
  onExecutionDate: (date: string) => void;
}) {
  return (
    <div className="form-grid">
      <Field label="Konto, von dem das Geld abgeht (Auftraggeberkonto)">
        {(control) => (
          <select {...control} name="account" defaultValue={props.accounts.find((a) => a.purpose === "geschaeft")?.id ?? props.accounts[0]!.id}>
            {props.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {groupedIban(a.iban)}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Ausführungsdatum">
        {(control) => <DatumFeld {...control} value={props.executionDate} min={props.today} required onChange={props.onExecutionDate} />}
      </Field>
    </div>
  );
}
