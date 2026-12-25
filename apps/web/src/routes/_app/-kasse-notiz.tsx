import { cashBookingLabel, isKapitalgesellschaft, type Rechtsform } from "@haben/core";
import { Field } from "../../components/Field.tsx";
import type { Mode } from "./-kasse-hinweis.ts";

const beispiel = (kind: Mode, rechtsform: Rechtsform) => {
  if (kind === "einnahme") return "z. B. Weihnachtsmarkt 28.11., Tagessumme";
  if (kind === "einlage") return "z. B. Wechselgeld";
  if (kind === "entnahme") return isKapitalgesellschaft(rechtsform) ? "z. B. Auszahlung an den Gesellschafter" : "z. B. privater Einkauf";
  return kind === "rechnung" ? "Rechnungsnummer und Kunde" : cashBookingLabel(kind, rechtsform);
};

const hinweis = (kind: Mode) => {
  if (kind === "einnahme" || kind === "rechnung") return undefined;
  return kind === "einlage" || kind === "entnahme"
    ? "Wofür das Geld ist. Der Anlass steht im Kassenbuch und auf dem Eigenbeleg und lässt sich nach dem Buchen nicht ändern."
    : "Steht im Kassenbuch und als Anlass auf dem Eigenbeleg und lässt sich nach dem Buchen nicht ändern.";
};

/**
 * Text einer Kassenbuchung; ohne Rechnung ist er als Notiz der Nachweis und Pflicht. Bei Einlage und Entnahme fragt das Feld
 * nach dem Anlass, freiwillig (#3377). Mit der Pflicht wechselt auch der `key` am Aufruf.
 */
export function NotizFeld({ kind, rechtsform }: { kind: Mode; rechtsform: Rechtsform }) {
  const pflicht = kind === "einnahme";
  const anlass = kind === "einlage" || kind === "entnahme";
  return (
    <Field label={pflicht ? "Notiz" : anlass ? "Anlass (optional)" : "Text (optional)"} hint={hinweis(kind)} style={{ gridColumn: "1 / -1" }}>
      {(control) => <input {...control} name="text" maxLength={300} required={pflicht} placeholder={beispiel(kind, rechtsform)} />}
    </Field>
  );
}
