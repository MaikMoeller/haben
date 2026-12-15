import { ownerLabels, RECURRENCE_KEYS, RECURRENCES, type Recurrence, type Rechtsform } from "@haben/core";
import type { RefObject } from "react";
import { ContactCombobox, type ContactChoice } from "./ContactCombobox.tsx";
import { type SteuerNachweis, SteuerNachweisFeld, VertragFeld } from "./DauerbelegDokument.tsx";
import type { DauerbelegValues } from "./DauerbelegForm.tsx";
import { DatumFeld } from "./DatumFeld.tsx";
import { EditorHeaderGrid } from "./EditorHeaderGrid.tsx";
import { Field } from "./Field.tsx";
import { asCombobox, PlaceholderField } from "./PlaceholderField.tsx";
import { Select } from "./Select.tsx";
import type { PlaceholderGroup } from "../lib/placeholders.ts";

/* Karten „Vorlagedaten“ und „Termine“ des Formulars für einen Dauerbeleg (DauerbelegForm.tsx, DESIGN.md, Beleg-Editoren);
   die Positionen stehen in DauerbelegPositionen.tsx, das Seltene eingeklappt in DauerbelegAbschnitte.tsx */

export type Rate = 1900 | 700 | 0;
export const RATES: Rate[] = [1900, 700, 0];

/** Bearbeitbarer Stand ohne Beträge; Fälligkeit und Ende als Text */
export type DauerbelegState = Omit<DauerbelegValues, "amounts" | "taxShown" | "kleinbetrag" | "endDate" | "dueDays"> & {
  endDate: string;
  dueDays: string;
};

export type Fehler = (key: string) => string | undefined;
export type TeilProps = { v: DauerbelegState; set: (patch: Partial<DauerbelegState>) => void; error: Fehler };

/** Aus eigenem Geld bezahlt heißt je nach Rechtsform Privateinlage oder Verrechnungskonto des Gesellschafters */
const bezahlungen = (rechtsform: Rechtsform) => [
  { value: "bank", label: "Über das Geschäftskonto", description: "Haben ordnet die Abbuchung im Bankabgleich zu." },
  { value: "privat", label: ownerLabels(rechtsform).documentPaid },
  { value: "kasse", label: "Bar aus der Kasse" },
];

/**
 * Wer und was die Buchung entscheidet, wie die Belegdaten am Eingangsbeleg: Bezeichnung und Lieferant, Bezahlung, was das
 * Dokument zur Umsatzsteuer sagt, das Dokument selbst und seine Nummer, die jeder Beleg trägt
 */
export function DauerbelegDaten(
  props: TeilProps & {
    suppliers: ContactChoice[];
    rechtsform: Rechtsform;
    pickSupplier: (supplier: ContactChoice | null) => void;
    onCreateSupplier: (name: string) => void;
    /** Platzhalter für die Vertragsnummer (dauerbelegPlatzhalter) */
    platzhalter: readonly PlaceholderGroup[];
    dokument: {
      isNew: boolean;
      withoutFile: boolean;
      fileRef: RefObject<HTMLInputElement | null>;
      setHasFile: (has: boolean) => void;
      nachweis: SteuerNachweis;
      chooseNachweis: (nachweis: SteuerNachweis) => void;
      kleinunternehmer: boolean;
      /** Die hinterlegte Datei, verlinkt am Feld (#355) */
      aktuell: { href: string; name: string; groesse: string } | null;
    };
  },
) {
  const { v, set, error, suppliers, rechtsform, pickSupplier, onCreateSupplier, platzhalter, dokument } = props;
  /** Wer den Namen von Hand ändert, meint einen anderen Lieferanten: die Verknüpfung fällt weg */
  const tippeName = (name: string) =>
    set({
      supplierName: name,
      ...(v.supplierContactId && suppliers.find((s) => s.id === v.supplierContactId)?.name !== name ? { supplierContactId: null } : {}),
    });
  return (
    <section className="card card-editor" aria-labelledby="dauerbeleg-daten">
      <h2 id="dauerbeleg-daten">Vorlagedaten</h2>
      <EditorHeaderGrid>
        <Field label="Bezeichnung" error={error("name")} className="ek-halb">
          {(control) => (
            <input
              {...control}
              name="name"
              value={v.name}
              onChange={(e) => set({ name: e.target.value })}
              maxLength={200}
              placeholder="z. B. Büromiete Hafenstraße"
              required
            />
          )}
        </Field>
        {/* Ein Feld für Name und Kontakt wie am Beleg (#1253): Der Name darf frei stehen, eine Wahl aus den Kontakten verknüpft ihn */}
        <Field label="Lieferant" error={error("supplier")} className="ek-halb" hint={v.supplierContactId ? "Aus den Kontakten gewählt." : undefined}>
          {(control) => (
            <ContactCombobox
              {...control}
              rolle="lieferant"
              contacts={suppliers}
              contactId={v.supplierContactId ?? ""}
              freitext={{ value: v.supplierName, onInput: tippeName }}
              placeholder="Name oder Kontakt suchen"
              required
              onChoose={(id) => pickSupplier(suppliers.find((s) => s.id === id) ?? null)}
              onCreate={onCreateSupplier}
            />
          )}
        </Field>
        <Field label="Bezahlung" className="ek-halb">
          {(control) => (
            <Select
              {...control}
              name="payment"
              value={v.payment}
              options={bezahlungen(rechtsform)}
              onChange={(payment) => set({ payment: payment as DauerbelegValues["payment"] })}
            />
          )}
        </Field>
        <SteuerNachweisFeld nachweis={dokument.nachweis} chooseNachweis={dokument.chooseNachweis} kleinunternehmer={dokument.kleinunternehmer} />
        <VertragFeld
          error={error}
          isNew={dokument.isNew}
          withoutFile={dokument.withoutFile}
          aktuell={dokument.aktuell}
          fileRef={dokument.fileRef}
          setHasFile={dokument.setHasFile}
        />
        <PlaceholderField
          label="Vertrags- oder Kundennummer (optional)"
          className="ek-halb"
          placeholders={platzhalter}
          value={v.reference}
          error={error("reference")}
          hint="Steht als Rechnungsnummer an jedem Beleg und hilft im Bankabgleich."
        >
          {(control) => (
            <input {...asCombobox(control)} name="reference" value={v.reference} onChange={(e) => set({ reference: e.target.value })} maxLength={100} />
          )}
        </PlaceholderField>
      </EditorHeaderGrid>
    </section>
  );
}

/** Wann: erster bzw. nächster Termin, Intervall, Fälligkeit und Ende, wie die Karte „Termine“ der Serie */
export function DauerbelegTermine({
  v,
  set,
  error,
  isNew,
  onTerminUngueltig,
  onEndeUngueltig,
}: TeilProps & { isNew: boolean; onTerminUngueltig: (ungueltig: boolean) => void; onEndeUngueltig: (ungueltig: boolean) => void }) {
  return (
    <section className="card card-editor" aria-labelledby="dauerbeleg-termine">
      <h2 id="dauerbeleg-termine">Termine</h2>
      <EditorHeaderGrid>
        <Field
          label={isNew ? "Erster Beleg am" : "Nächster Beleg am"}
          className="ek-halb"
          error={error("nextDate")}
          // Die folgenden Termine nennt die Seitenspalte; verpasste legt Haben mit ihrem Datum an (docs/belege.md)
          hint="Belegdatum, etwa der Zahlungsbeginn laut Vertrag. Verpasste Termine holt Haben nach."
        >
          {(control) => (
            <DatumFeld {...control} name="nextDate" value={v.nextDate} onChange={(wert) => set({ nextDate: wert })} onUngueltig={onTerminUngueltig} required />
          )}
        </Field>
        <Field label="Intervall" className="ek-halb">
          {(control) => (
            <Select
              {...control}
              name="recurrence"
              value={v.recurrence}
              options={RECURRENCE_KEYS.map((key) => ({ value: key, label: RECURRENCES[key] }))}
              onChange={(recurrence) => set({ recurrence: recurrence as Recurrence })}
            />
          )}
        </Field>
        <Field
          label="Fällig Tage nach dem Termin"
          className="ek-halb"
          error={error("due")}
          hint="0 = am Termin, etwa 3 für eine Miete bis zum dritten des Monats."
        >
          {(control) => <input {...control} name="dueDays" inputMode="numeric" value={v.dueDays} onChange={(e) => set({ dueDays: e.target.value })} />}
        </Field>
        <Field label="Endet nach dem (optional)" className="ek-halb" error={error("endDate")}>
          {(control) => <DatumFeld {...control} name="endDate" value={v.endDate} onChange={(wert) => set({ endDate: wert })} onUngueltig={onEndeUngueltig} />}
        </Field>
      </EditorHeaderGrid>
    </section>
  );
}
