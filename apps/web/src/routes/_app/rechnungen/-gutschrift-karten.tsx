import { useId } from "react";
import { CategoryCombobox } from "../../../components/CategoryCombobox.tsx";
import { ContactCombobox } from "../../../components/ContactCombobox.tsx";
import { DatumFeld } from "../../../components/DatumFeld.tsx";
import { EditorHeaderGrid } from "../../../components/EditorHeaderGrid.tsx";
import { Field } from "../../../components/Field.tsx";
import { NewTabLink } from "../../../components/NewTabLink.tsx";
import { LinesCard } from "../../../components/LinesCard.tsx";
import type { ExpenseCategory } from "@haben/core";
import { hasDomesticVatId, type NewSelfBilling, type SelfBillingForm } from "./-gutschrift-zustand.ts";

/** An wen, für wann und auf welche Kategorie */
export function SelfBillingDetails({ form, data }: { form: SelfBillingForm; data: NewSelfBilling }) {
  const { fields, set, check } = form;
  const smallBusinessHint = useId();
  return (
    <section className="card card-editor" aria-labelledby="gutschrift-angaben">
      <h2 id="gutschrift-angaben">Angaben</h2>
      <p className="hint">
        Du schreibst die Rechnung deines Lieferanten selbst und bezahlst sie. Das müsst ihr vorher vereinbart haben, sonst gilt sie nicht als Rechnung und du
        bekommst keine Vorsteuer zurück. Nicht für Leistungen nach § 13b UStG, etwa Bauleistungen an Bauunternehmen.{" "}
        <NewTabLink href="https://haben.app/rechnungen.html#gutschrift-an-einen-lieferanten">Mehr zur Gutschrift</NewTabLink>
      </p>
      <EditorHeaderGrid>
        <Field label="Lieferant" error={check.error("contact") ?? data.supplierProblems[fields.contactId]} className="ek-kunde">
          {(control) => (
            <ContactCombobox
              {...control}
              rolle="lieferant"
              contacts={form.suppliers}
              contactId={fields.contactId}
              onChoose={form.chooseSupplier}
              onCreate={form.setNewName}
              required
            />
          )}
        </Field>
        <Field
          label={`Steuernummer des Lieferanten${form.supplier && hasDomesticVatId(form.supplier) ? " (optional)" : ""}`}
          error={check.error("taxNumber")}
          className="ek-datum"
        >
          {(control) => (
            <input
              {...control}
              name="supplierTaxNumber"
              value={fields.taxNumber}
              maxLength={20}
              autoComplete="off"
              onChange={(e) => set({ taxNumber: e.target.value })}
            />
          )}
        </Field>
        <Field label="Leistung von (optional)" error={check.error("serviceFrom")} className="ek-datum">
          {(control) => <DatumFeld {...control} name="serviceFrom" value={fields.serviceFrom} onChange={(serviceFrom) => set({ serviceFrom })} />}
        </Field>
        <Field label="Leistung bis" error={check.error("serviceTo")} className="ek-datum">
          {(control) => (
            <DatumFeld {...control} name="serviceTo" value={fields.serviceTo} max={data.today} onChange={(serviceTo) => set({ serviceTo })} required />
          )}
        </Field>
        <Field label="Zahlungsziel in Tagen" error={check.error("paymentTermDays")} className="ek-datum">
          {(control) => (
            <input
              {...control}
              name="paymentTermDays"
              className="num"
              inputMode="numeric"
              value={fields.paymentTermDays}
              onChange={(e) => set({ paymentTermDays: e.target.value })}
              required
            />
          )}
        </Field>
        <Field label="Kategorie" error={check.error("category")} className="ek-kunde">
          {(control) => (
            <CategoryCombobox
              {...control}
              categories={data.categories}
              value={fields.category}
              onChoose={(category) => set({ category: category as ExpenseCategory | "" })}
              required
            />
          )}
        </Field>
        <div className="checkbox-hinted" style={{ gridColumn: "1 / -1" }}>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={fields.smallBusiness}
              onChange={(e) => set({ smallBusiness: e.target.checked })}
              aria-describedby={smallBusinessHint}
            />
            Lieferant ist Kleinunternehmer
          </label>
          <span id={smallBusinessHint} className="field-hint">
            Dann steht keine Umsatzsteuer auf der Gutschrift, sondern der Hinweis auf § 19 UStG.
          </span>
        </div>
      </EditorHeaderGrid>
    </section>
  );
}

/** Positionen wie bei der direkten Auftragsbestätigung; der Artikelkatalog fehlt, er enthält die eigenen Leistungen */
export function SelfBillingLines({ form, data }: { form: SelfBillingForm; data: NewSelfBilling }) {
  const { fields, set } = form;
  return (
    <LinesCard
      duplizieren
      positionen={{ lines: form.lines, setLines: form.setLines, parsed: form.parsed }}
      preise={{ special: fields.smallBusiness, priceMode: fields.smallBusiness ? null : fields.priceMode, setPriceMode: (priceMode) => set({ priceMode }) }}
      units={data.units}
      catalog={{ articles: [], language: "de", mitRabatt: true }}
      error={form.check.error}
      texte={{
        intro: fields.intro,
        note: fields.note,
        setIntro: (intro) => set({ intro }),
        setNote: (note) => set({ note }),
        blocks: data.textBlocks,
        contactId: fields.contactId || null,
        platzhalterHinweis: "Platzhalter setzt Haben auf Gutschriften nicht ein.",
        platzhalter: [],
        platzhalterNamen: [],
      }}
      arbeitskosten={false}
      summe="Gesamtbetrag"
    />
  );
}
