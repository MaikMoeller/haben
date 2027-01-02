import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { ContactCombobox } from "../../../components/ContactCombobox.tsx";
import { DatumFeld } from "../../../components/DatumFeld.tsx";
import { EditorHeaderGrid } from "../../../components/EditorHeaderGrid.tsx";
import { Field } from "../../../components/Field.tsx";
import { LinesCard } from "../../../components/LinesCard.tsx";
import { OrderReferenceFields } from "../../../components/OrderReferenceFields.tsx";
import { BELEG_NAMEN, BESTAETIGUNG_PLATZHALTER } from "../../../components/beleg-platzhalter-werte.ts";
import { LETZTES_DATUM } from "../../../lib/jahre.ts";
import type { ConfirmationFormState, NewConfirmation } from "./-bestaetigung-zustand.ts";

// Karten der neuen Auftragsbestätigung wie im Rechnungseditor (DESIGN.md, Beleg-Editoren): Auftragsdaten, Referenznummern
// und Positionen. Aus einem Angebot stehen dessen Positionen fest da

export const CONFIRMATION_FORM_ID = "confirmation-form";

/** Wer und wann: Kunde oder das Angebot, Belegdatum, bei der direkten Bestätigung die Leistung */
export function ConfirmationDetails({ form }: { form: ConfirmationFormState }) {
  const { quote, direct, check } = form;
  return (
    <section className="card card-editor" aria-labelledby="auftrag">
      <h2 id="auftrag">Auftragsdaten</h2>
      <EditorHeaderGrid>
        {quote ? (
          <p className="ek-kunde" style={{ margin: 0 }}>
            Aus Angebot{" "}
            <Link to="/angebote/$id" params={{ id: quote.id }}>
              {quote.number}
            </Link>{" "}
            für {quote.customer}
          </p>
        ) : (
          <Field label="Kunde" error={check.error("contact")} className="ek-kunde">
            {(control) => (
              <ContactCombobox
                {...control}
                rolle="kunde"
                contacts={form.allContacts}
                contactId={form.contactId}
                onChoose={(id) => form.chooseContact(id)}
                onCreate={form.setNewName}
                required
              />
            )}
          </Field>
        )}
        <Field label="Belegdatum" error={check.error("date")} className="ek-datum">
          {(control) => (
            <DatumFeld {...control} name="issueDate" min={form.minDate} max={LETZTES_DATUM} value={form.issueDate} onChange={form.setIssueDate} required />
          )}
        </Field>
        {direct && (
          <>
            <Field label="Leistung von" className="ek-datum">
              {(control) => <DatumFeld {...control} name="serviceFrom" value={form.serviceFrom} onChange={form.setServiceFrom} />}
            </Field>
            <Field label="Leistung bis" error={check.error("serviceTo")} className="ek-datum">
              {(control) => <DatumFeld {...control} name="serviceTo" value={form.serviceTo} onChange={form.setServiceTo} />}
            </Field>
          </>
        )}
      </EditorHeaderGrid>
    </section>
  );
}

/** Positionen der direkten Bestätigung, gebaut wie in Rechnung und Serie (LinesCard) */
export function ConfirmationLines({ form, direct }: { form: ConfirmationFormState; direct: NonNullable<NewConfirmation["direct"]> }) {
  // Kennzeichen und Arbeitsanteil bringt der Artikel mit. Einmal gezeigt, bleibt die Auswahl stehen, auch auf „Material“.
  const gekennzeichnet = form.lines.some((line) => line.arbeitskosten);
  const [mitKosten, setMitKosten] = useState(gekennzeichnet);
  if (gekennzeichnet && !mitKosten) setMitKosten(true);
  return (
    <LinesCard
      duplizieren
      positionen={{ lines: form.lines, setLines: form.setLines, parsed: form.parsed }}
      // Ohne Steuerausweis (Kleinunternehmer) gelten die Preise ohne Wahl
      preise={{ special: form.special, priceMode: form.special ? null : form.priceMode, setPriceMode: form.setPriceMode }}
      units={direct.units}
      catalog={{ articles: direct.articles, language: form.allContacts.find((c) => c.id === form.contactId)?.language ?? "de", mitRabatt: true }}
      error={form.check.error}
      texte={{
        intro: form.intro,
        note: form.note,
        setIntro: form.setIntro,
        setNote: form.setNote,
        blocks: direct.textBlocks,
        contactId: form.contactId || null,
        platzhalterHinweis: "Platzhalter wie {nummer} oder {betrag} setzt Haben beim Festschreiben ein.",
        platzhalter: BESTAETIGUNG_PLATZHALTER,
        platzhalterNamen: BELEG_NAMEN,
      }}
      arbeitskosten={mitKosten}
      summe="Gesamtbetrag"
    />
  );
}

/**
 * Referenznummern wie an Angebot und Rechnung (#4708), anders als dort offen: Rahmenvertrag, Abruf und Kommission gehören zum
 * Auftrag und wären eingeklappt leicht zu übersehen
 */
export function ConfirmationReferences({ form }: { form: ConfirmationFormState }) {
  return (
    <section className="card card-editor" aria-labelledby="referenzen">
      <h2 id="referenzen">Referenznummern</h2>
      <OrderReferenceFields value={form.references} onChange={form.setReferences} hideLabel />
    </section>
  );
}
