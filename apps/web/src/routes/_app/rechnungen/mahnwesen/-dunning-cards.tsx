import {
  belegartWorte,
  DEFAULT_INTEREST_MARKUP,
  DUNNING_LEVELS,
  formatEuro,
  formatHundredths,
  type BasisPoints,
  type CustomerType,
  type DunningAmounts,
  type DunningLevel,
} from "@haben/core";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { DatumFeld } from "../../../../components/DatumFeld.tsx";
import { EditorHeaderGrid } from "../../../../components/EditorHeaderGrid.tsx";
import { Field } from "../../../../components/Field.tsx";
import { FormattedTextarea } from "../../../../components/FormattedTextarea.tsx";
import { PlaceholderField } from "../../../../components/PlaceholderField.tsx";
import { Select, type SelectOption } from "../../../../components/Select.tsx";
import { TotalsTable } from "../../../../components/TotalsTable.tsx";
import { formatDate } from "../../../../lib/format.ts";
import type { DunningDraft, DunningForm } from "./-dunning-form.ts";
import { ratenWort, tageText } from "./-mahnung-texte.ts";

/*
 * Karten des Mahnungseditors nach dem Muster der Beleg-Editoren (DESIGN.md, #355): Mahndaten mit Stufe und Frist, Forderung
 * in der Folge des Blatts: Einleitung, was zum offenen Betrag dazukommt, die Summe, Schluss
 */

type CardProps = { draft: DunningDraft; form: DunningForm };

/** Basispunkte als Prozent: 127 → „1,27 %“ */
const percent = (basisPoints: BasisPoints) => `${formatHundredths(basisPoints)} %`;

/** Alle Stufen; was vor der nächsten liegt, steht ausgegraut mit Grund am Ende (DESIGN.md, Felder) */
export function levelOptions(next: DunningLevel, reason: string | null): SelectOption[] {
  const levels = [1, 2, 3] as const;
  const option = (level: DunningLevel): SelectOption => ({ value: String(level), label: DUNNING_LEVELS[level].label });
  return [
    ...levels.filter((level) => level >= next).map(option),
    ...levels.filter((level) => level < next).map((level) => ({ ...option(level), disabledReason: reason })),
  ];
}

/** Verzugszinsen nach Kundenart, der Satz als zweite Zeile */
export function interestOptions(baseRate: BasisPoints | null): SelectOption[] {
  const option = (value: CustomerType, label: string): SelectOption => ({
    value,
    label,
    ...(baseRate === null
      ? {}
      : {
          description: `${percent(baseRate + DEFAULT_INTEREST_MARKUP[value])} im Jahr, Basiszinssatz plus ${DEFAULT_INTEREST_MARKUP[value] / 100} Prozentpunkte`,
        }),
  });
  return [{ value: "", label: "Keine" }, option("geschaeftskunde", "Geschäftskunde"), option("verbraucher", "Verbraucher")];
}

export function DunningDataCard({ draft, form }: CardProps) {
  const { invoice } = draft;
  const { wort } = belegartWorte(invoice.documentType);
  const { raten } = invoice;
  return (
    <section className="card stack dunning-card" aria-labelledby="mahndaten">
      <h2 id="mahndaten">Mahndaten</h2>
      <p className="small muted">
        {wort} {invoice.number} an {invoice.customer} vom {formatDate(invoice.issueDate)}, {raten && `${ratenWort(raten)} `}fällig seit{" "}
        {formatDate(invoice.dueDate)}, offen {formatEuro(invoice.open)}.
        {raten && raten.at(-1)!.nr < raten.at(-1)!.von && " Spätere Raten mahnst du damit nicht."}
      </p>
      <EditorHeaderGrid>
        <Field className="ek-halb" label="Stufe">
          {(control) => (
            <Select
              {...control}
              value={String(form.level)}
              options={levelOptions(draft.level, draft.earlierLevelReason)}
              onChange={(value) => form.chooseLevel(Number(value) as DunningLevel)}
            />
          )}
        </Field>
        <Field className="ek-halb" label="Neue Zahlungsfrist" error={form.error("dueDate")}>
          {(control) => <DatumFeld {...control} value={form.dueDate} onChange={form.setDueDate} required />}
        </Field>
      </EditorHeaderGrid>
    </section>
  );
}

export function ClaimCard({ draft, form }: CardProps) {
  const { amounts, error, placeholders } = form;
  return (
    <section className="card stack dunning-card" aria-labelledby="forderung">
      <h2 id="forderung">Forderung</h2>
      <PlaceholderField label="Einleitung" placeholders={placeholders} value={form.intro} error={error("intro")}>
        {(control) => <FormattedTextarea {...control} value={form.intro} onChange={(e) => form.setIntro(e.target.value)} maxLength={2000} rows={5} />}
      </PlaceholderField>
      <SurchargeFields draft={draft} form={form} />
      <ClaimTotals amounts={amounts} documentType={draft.invoice.documentType} raten={draft.invoice.raten?.length} />
      <PlaceholderField label="Schluss" placeholders={placeholders} value={form.closing}>
        {(control) => <FormattedTextarea {...control} value={form.closing} onChange={(e) => form.setClosing(e.target.value)} maxLength={2000} rows={3} />}
      </PlaceholderField>
      {/* Steht leer bereit: Der Screenreader sagt den Hinweis an, wenn er mit Gebühr oder Zinsen erscheint (DESIGN.md, Felder) */}
      <div className="field-hint" aria-live="polite">
        {amounts.total > amounts.open &&
          "Gebühren und Zinsen sind keine Rechnung: Zahlt der Kunde sie, ordnest du den Mehrbetrag im Bankabgleich „Mahngebühren und Verzugszinsen“ zu."}
      </div>
    </section>
  );
}

/** Was zum offenen Betrag dazukommt: Mahngebühr, Verzugszinsen und Verzugspauschale; die Summe steht darunter */
function SurchargeFields({ draft, form }: CardProps) {
  const flatFeeHint = useId();
  return (
    <>
      <EditorHeaderGrid>
        <Field className="ek-halb" label="Mahngebühr (€)" error={form.error("fee")}>
          {(control) => <input {...control} inputMode="decimal" value={form.fee} placeholder="0,00" onChange={(e) => form.setFee(e.target.value)} />}
        </Field>
        <Field
          className="ek-halb"
          label="Verzugszinsen"
          hint={
            draft.baseRate === null ? (
              <>
                Für Zinsen den Basiszinssatz in den{" "}
                <Link to="/einstellungen" search={{ bereich: "firma" }} hash="company-dunning">
                  Einstellungen
                </Link>{" "}
                eintragen.
              </>
            ) : (
              `Basiszinssatz ${percent(draft.baseRate)}`
            )
          }
        >
          {(control) => (
            <Select
              {...control}
              value={form.interest}
              options={interestOptions(draft.baseRate)}
              onChange={(value) => form.setInterest(value as CustomerType | "")}
              disabled={draft.baseRate === null}
            />
          )}
        </Field>
      </EditorHeaderGrid>
      <div className="checkbox-hinted">
        <label className="checkbox">
          <input type="checkbox" checked={form.flatFee} aria-describedby={flatFeeHint} onChange={(e) => form.setFlatFee(e.target.checked)} />
          Verzugspauschale 40 €
        </label>
        <span id={flatFeeHint} className="field-hint">
          Nur bei Geschäftskunden (§ 288 Abs. 5 BGB). Von Mahngebühr und Pauschale zählt nur der höhere Betrag.
        </span>
      </div>
    </>
  );
}

/** Offener Betrag, was dazukommt, und was der Kunde damit zahlen soll */
export function ClaimTotals({
  amounts,
  documentType,
  raten = 0,
}: {
  amounts: DunningAmounts;
  documentType?: DunningDraft["invoice"]["documentType"];
  /** Zahl der fehlenden Raten (#4065); jede verzinst sich ab ihrem eigenen Termin */
  raten?: number;
}) {
  const added = [
    // Mit Pauschale ist fee nur der Teil darüber (§ 288 Abs. 5 Satz 3 BGB), benannt wie auf dem Blatt
    { label: amounts.flatFee > 0 ? "Mahngebühr, soweit über der Pauschale" : "Mahngebühr", cents: amounts.fee },
    { label: "Verzugspauschale", cents: amounts.flatFee },
    {
      label: `Zinsen ${percent(amounts.interestRate)} ${raten > 1 ? "je Rate ab dem vereinbarten Termin" : `für ${tageText(amounts.interestDays)}`}`,
      cents: amounts.interest,
    },
  ].filter((row) => row.cents > 0);
  return (
    <TotalsTable
      rows={[
        { label: raten === 0 ? `Offener ${belegartWorte(documentType).betrag}` : raten === 1 ? "Fehlende Rate" : "Fehlende Raten", cents: amounts.open },
        ...added,
      ].map(({ label, cents }) => ({
        label,
        amount: formatEuro(cents),
      }))}
      total={{ label: "Zu zahlen", amount: formatEuro(amounts.total) }}
    />
  );
}
