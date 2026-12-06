import { BELEG_PLATZHALTER, continuesQuoteBlock, discountedLineAmount, lineSubtotals } from "@haben/core";
import { useEffect, useRef, useState } from "react";
import type { LineState } from "../lib/editor-lines.ts";
import { CatalogCombobox } from "./ArticleCombobox.tsx";
import { ArbeitskostenField } from "./ArbeitskostenField.tsx";
import { AlternativeHinzufuegen, Angebotssumme, PositionHinzufuegen, positionNumbers } from "./AngebotsPositionen.tsx";
import { Field } from "./Field.tsx";
import { EditorLineRow, einzelpreisKopf } from "./InvoiceEditorLineRow.tsx";
import { aloneInBundle, DuplizierenGrenze, GroupedNumberingField } from "./LineLayout.tsx";
import { PositionsZeilen } from "./PositionsZeilen.tsx";
import { PropertyRetentionField } from "./PropertyRetentionField.tsx";
import { TextBlockField } from "./TextBlockField.tsx";
import type { InvoiceEditorModel } from "./use-invoice-editor.ts";

// Karte „Positionen“: Einleitung, je Zeile eine Position, Gesamtrabatt und Hinweis

export type PositionenBreite = "breit" | "mittel" | "schmal" | "handy";

/** Breitenstufen der Positionskarte nach ihrer eigenen Inhaltsbreite (#358, ohne CSS container-type wegen Chromium-159-Bug #2611) */
export function positionenBreite(px: number): PositionenBreite {
  if (px >= 1180) return "breit";
  if (px <= 520) return "handy";
  if (px <= 740) return "schmal";
  return "mittel";
}

function usePositionenBreite() {
  const ref = useRef<HTMLDivElement>(null);
  const [breite, setBreite] = useState<PositionenBreite>("mittel");
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const messen = (w: number) => {
      if (w > 0) setBreite(positionenBreite(w));
    };
    messen(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) messen(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, breite };
}

export function InvoiceEditorLines({ editor }: { editor: InvoiceEditorModel }) {
  const {
    amountLabel,
    arbeitskostenAusweisen,
    articles,
    contactId,
    discountIssue,
    discountText,
    editable,
    groupedNumbering,
    grossPrices,
    insertArticle,
    intro,
    kindIssue,
    lines,
    note,
    previewGross,
    previewNet,
    propertyRetention,
    quote,
    setDiscountText,
    setGroupedNumbering,
    setIntro,
    setNote,
    setArbeitskostenAusweisen,
    setPropertyRetention,
    textBlocks,
    touch,
  } = editor;
  const rahmen = usePositionenBreite();
  return (
    <section className="card positionen-karte-beleg" aria-labelledby="lines-heading">
      <h2 id="lines-heading">Positionen</h2>
      <TextBlockField
        label="Einleitung über den Positionen (optional)"
        kind="kopf"
        hint={editable ? PLATZHALTER_HINWEIS : undefined}
        value={intro}
        onChange={touch(setIntro)}
        blocks={textBlocks}
        contactId={contactId || null}
      />
      <div className="positionen-beleg-rahmen" ref={rahmen.ref} data-breite={rahmen.breite}>
        {/* Eigener Behälter, damit der stehende Spaltenkopf mit der letzten Position endet (#2644) */}
        <div className="positionen-liste">
          <div className="line-row with-discount head" aria-hidden="true">
            <div className="line-main">Position</div>
            <div className="line-zahlen">
              <div className="num">Menge</div>
              <div>Einheit</div>
              <div className="num">{einzelpreisKopf(grossPrices)}</div>
              <div>USt</div>
              <div className="num">Rabatt</div>
              <div className="num">{amountLabel}</div>
              <div />
            </div>
          </div>
          <SortierbarePositionen editor={editor} />
        </div>
        {kindIssue && (
          <p className="field-error" role="alert" style={{ margin: 0 }}>
            {kindIssue}.
          </p>
        )}
        <div className="actions">
          <PositionHinzufuegen editor={editor} />
          {articles.length > 0 && <CatalogCombobox articles={articles} onPick={insertArticle} />}
        </div>
        <GroupedNumberingField lines={lines} checked={groupedNumbering} onChange={setGroupedNumbering} />
        <Field
          label="Gesamtrabatt (optional)"
          error={discountIssue}
          hint={
            discountIssue
              ? undefined
              : `Auf die Summe der Positionen nach ihren Rabatten, je Steuersatz anteilig; ein Betrag gilt ${grossPrices ? "brutto" : "netto"}. Skonto bleibt davon getrennt.`
          }
        >
          {(control) => (
            <input {...control} value={discountText} placeholder="z. B. 5 % oder 100,00" onChange={(e) => touch(setDiscountText)(e.target.value)} />
          )}
        </Field>
        {quote && <Angebotssumme betrag={grossPrices ? previewGross : previewNet} brutto={grossPrices} ohne={lines.some((l) => l.kind !== null)} />}
      </div>
      <TextBlockField
        label={quote ? "Hinweis auf dem Angebot (optional)" : "Hinweis auf der Rechnung (optional)"}
        kind="fuss"
        hint={editable ? PLATZHALTER_HINWEIS : undefined}
        value={note}
        onChange={touch(setNote)}
        blocks={textBlocks}
        contactId={contactId || null}
      />
      {!quote && <PropertyRetentionField checked={propertyRetention} onChange={touch(setPropertyRetention)} inherited={!editable} />}
      <ArbeitskostenField checked={arbeitskostenAusweisen} onChange={setArbeitskostenAusweisen} />
      {editable && (
        <p className="small muted" style={{ margin: 0 }}>
          Platzhalter in Einleitung und Hinweis, eingesetzt in der Vorschau und beim Festschreiben:{" "}
          {Object.entries(BELEG_PLATZHALTER)
            .map(([key, label]) => `{${key}} (${label})`)
            .join(", ")}
          .
        </p>
      )}
    </section>
  );
}

/** Im Angebot wandert eine Hauptposition mit ihren Alternativen (#358) */
const angebotsBlock = (list: LineState[], i: number) =>
  continuesQuoteBlock(
    list.map((l) => l.kind),
    i,
  );

/** Die Positionen, mit Griff zum Verschieben; Überschrift und Zwischensumme als eigene Zeilen (PositionsZeilen) */
function SortierbarePositionen({ editor }: { editor: InvoiceEditorModel }) {
  const { groupedNumbering, lines, parsed, quote, setDirty, setLines, updateLine } = editor;
  // Zwischensummen wie auf dem Blatt (#2084); eine unvollständige Position macht ihre Summe unbestimmt (NaN, angezeigt als „–“)
  const subtotals = lineSubtotals(
    parsed,
    (p) => (p.valid ? discountedLineAmount(p) : Number.NaN),
    (p) => !quote || p.kind === null,
    groupedNumbering,
  );
  const alone = aloneInBundle(parsed);
  const nummern = positionNumbers(lines, quote, groupedNumbering);
  return (
    <>
      {editor.editable && <DuplizierenGrenze anzahl={lines.length} />}
      <PositionsZeilen
        lines={lines}
        setLines={(update) => {
          setLines(update);
          setDirty(true);
        }}
        nummern={nummern}
        grouped={groupedNumbering}
        subtotals={subtotals}
        continuesLine={quote ? angebotsBlock : undefined}
        updateHeading={(key, heading) => updateLine(key, { heading })}
        renderLine={(line, index, griff) => (
          <EditorLineRow key={line.key} editor={editor} line={line} index={index} nummer={nummern[index]!} alone={alone.has(index)} griff={griff} />
        )}
        // Unter der letzten Alternative einer normalen Position (#358)
        unterBlock={(index) =>
          quote && lines[index]!.kind === null && <AlternativeHinzufuegen key="alternative" editor={editor} index={index} nummer={nummern[index]!} />
        }
      />
    </>
  );
}

/** Am Feld selbst, damit Screenreader ihn mit Einleitung und Hinweis vorlesen; die Liste steht unter den Positionen */
const PLATZHALTER_HINWEIS = "Platzhalter wie {nummer}, {betrag} oder {iban} setzt Haben in der Vorschau und beim Festschreiben ein; Liste unten.";
