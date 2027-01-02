import { ownerLabels, RECURRENCE_KEYS, RECURRENCES, type Recurrence, recurrenceParts, type Rechtsform } from "@haben/core";
import type { RefObject } from "react";
import { ContactCombobox, type ContactChoice } from "./ContactCombobox.tsx";
import { type SteuerNachweis, SteuerNachweisFeld, VertragFeld } from "./DauerbelegDokument.tsx";
import type { DauerbelegAnfang, DauerbelegValues } from "../lib/dauerbeleg-werte.ts";
import type { LaufzeitState } from "../lib/vertragslaufzeit.ts";
import { DatumFeld } from "./DatumFeld.tsx";
import { EditorHeaderGrid } from "./EditorHeaderGrid.tsx";
import { Field } from "./Field.tsx";
import { asCombobox, PlaceholderField } from "./PlaceholderField.tsx";
import { Select } from "./Select.tsx";
import type { PlaceholderGroup } from "../lib/placeholders.ts";
import { ankerMitTermin, startMitTermin } from "../lib/dauerbeleg.ts";

/* Karten „Vorlagedaten“ und „Termine“ des Formulars für einen Dauerbeleg (DauerbelegForm.tsx, DESIGN.md, Beleg-Editoren);
   die Positionen stehen in DauerbelegPositionen.tsx, das Seltene eingeklappt in DauerbelegAbschnitte.tsx */

export type Rate = 1900 | 700 | 0;
export const RATES: Rate[] = [1900, 700, 0];

/** Bearbeitbarer Stand ohne Beträge; Fälligkeit, Vertragsbeginn und Ende als Text; Ankertag als Text wie getippt (#3390) */
export type DauerbelegState = Omit<
  DauerbelegAnfang,
  "amounts" | "taxShown" | "kleinbetrag" | "startDate" | "endDate" | "dueDays" | "anchorDay" | "laufzeit"
> & {
  startDate: string;
  endDate: string;
  dueDays: string;
  anchorDay: string;
  /** Der Ankertag wurde von Hand geändert: Dann folgt er dem Termin nicht mehr (#3390) */
  anchorDayManuell: boolean;
  laufzeit: LaufzeitState;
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
      /** Die Datei eines Belegs (#3298): steht fest, kein Hochladen */
      datei?: { href: string; name: string; groesse: string } | null;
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
          datei={dokument.datei ?? null}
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

/** Ankertag: Tag im Monat der Folgetermine; bei Wochen-Intervall ohne Wirkung und deshalb ausgeblendet (#3390) */
export function AnkertagFeld({ v, set, error }: TeilProps) {
  return (
    <Field label="Ankertag" className="ek-halb" error={error("anchorDay")} hint="Tag im Monat der Folgetermine. Der erste Beleg bleibt an seinem Datum.">
      {(control) => (
        <input
          {...control}
          name="anchorDay"
          inputMode="numeric"
          maxLength={2}
          value={v.anchorDay}
          onChange={(e) => set({ anchorDay: e.target.value, anchorDayManuell: true })}
        />
      )}
    </Field>
  );
}

/** Wann: erster bzw. nächster Termin, Vertragsbeginn, Intervall, Fälligkeit und Ende, wie die Karte „Termine“ der Serie */
export function DauerbelegTermine({
  v,
  set,
  error,
  isNew,
  onTerminUngueltig,
  onEndeUngueltig,
  onStartUngueltig,
  startUngueltig = false,
}: TeilProps & {
  isNew: boolean;
  onTerminUngueltig: (ungueltig: boolean) => void;
  onEndeUngueltig: (ungueltig: boolean) => void;
  onStartUngueltig: (ungueltig: boolean) => void;
  /** Ein vertippter Vertragsbeginn lässt den letzten gültigen stehen; solange gilt auch der Hinweis zum Termin nicht */
  startUngueltig?: boolean;
}) {
  // Der Lauf bleibt wie er ist (#3274): Ein Termin vor dem Vertragsbeginn wird nicht abgewiesen, nur genannt
  const vorBeginn = v.nextDate !== "" && v.startDate !== "" && v.nextDate < v.startDate;
  // Wochen haben keinen Ankertag: Die Folgetermine sind feste Abstände in Tagen (#3390)
  const wochen = recurrenceParts(v.recurrence).weeks !== null;
  return (
    <section className="card card-editor" aria-labelledby="dauerbeleg-termine">
      <h2 id="dauerbeleg-termine">Termine</h2>
      <EditorHeaderGrid>
        <Field
          label={isNew ? "Erster Beleg am" : "Nächster Beleg am"}
          className="ek-halb"
          error={error("nextDate")}
          // Die folgenden Termine nennt die Seitenspalte; verpasste legt Haben mit ihrem Datum an (docs/belege-dauerbelege.md)
          hint="Belegdatum, etwa der Zahlungsbeginn laut Vertrag. Verpasste Termine holt Haben nach."
        >
          {(control) => (
            <DatumFeld
              {...control}
              name="nextDate"
              value={v.nextDate}
              // Beim Anlegen zieht der Vertragsbeginn mit, solange er noch dem ersten Termin entspricht (#3274); der Ankertag
              // folgt dem Termin, solange er nicht von Hand geändert wurde (#3390)
              onChange={(wert) =>
                set({
                  nextDate: wert,
                  ...(isNew ? { startDate: startMitTermin(v.startDate, v.nextDate, wert) } : {}),
                  anchorDay: ankerMitTermin(v.anchorDay, wert, v.anchorDayManuell),
                })
              }
              onUngueltig={onTerminUngueltig}
              required
            />
          )}
        </Field>
        <Field label="Intervall" className="ek-halb" error={error("recurrence")}>
          {(control) => (
            <Select
              {...control}
              name="recurrence"
              value={v.recurrence || null}
              placeholder="Bitte wählen"
              options={RECURRENCE_KEYS.map((key) => ({ value: key, label: RECURRENCES[key] }))}
              onChange={(recurrence) => set({ recurrence: recurrence as Recurrence })}
            />
          )}
        </Field>
        {!wochen && <AnkertagFeld v={v} set={set} error={error} />}
        <Field
          label="Vertragsbeginn (gilt ab, optional)"
          className="ek-halb"
          error={error("startDate")}
          hint={!startUngueltig && vorBeginn ? "Der nächste Beleg liegt vor dem Vertragsbeginn." : undefined}
          announceHint
        >
          {(control) => (
            <DatumFeld {...control} name="startDate" value={v.startDate} onChange={(wert) => set({ startDate: wert })} onUngueltig={onStartUngueltig} />
          )}
        </Field>
        <Field label="Endet nach dem (optional)" className="ek-halb" error={error("endDate")}>
          {(control) => <DatumFeld {...control} name="endDate" value={v.endDate} onChange={(wert) => set({ endDate: wert })} onUngueltig={onEndeUngueltig} />}
        </Field>
        <Field
          label="Fällig Tage nach dem Termin"
          className="ek-halb"
          error={error("due")}
          hint="0 = am Termin, etwa 3 für eine Miete bis zum dritten des Monats."
        >
          {(control) => <input {...control} name="dueDays" inputMode="numeric" value={v.dueDays} onChange={(e) => set({ dueDays: e.target.value })} />}
        </Field>
      </EditorHeaderGrid>
    </section>
  );
}
