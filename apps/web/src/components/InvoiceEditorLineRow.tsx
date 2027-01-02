import { discountedLineAmount, formatCurrency, revenueAccount } from "@haben/core";
import type { ReactNode } from "react";
import { type LineState, newLineKey, nullPosition, type PositionsFeld, positionsSchluessel, wieArtikel } from "../lib/editor-lines.ts";
import { useKonten } from "../lib/use-konten.ts";
import { duplizierePositionOhneWerte } from "../lib/pflichtfelder-editor.ts";
import { canRemoveLine, KindTag, kautionActions, kindActions, mainNumberOf, positionNumbers, removeLine } from "./QuoteLines.tsx";
import { ArbeitskostenZelle } from "./ArbeitskostenField.tsx";
import { LineDetailField } from "./LineDescription.tsx";
import { ItemNumberField, LineNameField, QuantityUnitField } from "./LineFields.tsx";
import { LineDetailWithRequired } from "./LineDetailWithRequired.tsx";
import { Field } from "./Field.tsx";
import { LineAmount } from "./LineCell.tsx";
import { duplizierenAktionen, lineLayoutActions, PREIS_AUSBLENDEN_HINWEIS } from "./LineLayout.tsx";
import { LineImage, lineImageActions } from "./LineImage.tsx";
import { LineActions, LineHeader } from "./LineHeader.tsx";
import { ConfirmationHint, DeliveryNoteHint, confirmationHintId, confirmationOverrun, ZeroHint, zeroHintId } from "./LineErrors.tsx";
import { Select } from "./Select.tsx";
import type { InvoiceEditorModel } from "./use-invoice-editor.ts";
import { useVertrieb } from "../lib/use-rolle.tsx";

// Eine Position im Editor von Rechnung und Angebot: Bezeichnung mit Artikelsuche, Beschreibung, Zahlen und Knöpfe

export const STEUERSAETZE = [
  { value: "1900", label: "19 %" },
  { value: "700", label: "7 %" },
  { value: "0", label: "0 %" },
];

/** Spaltenkopf und Name am Handy: ob die Einzelpreise netto oder brutto gelten (#358) */
export const einzelpreisKopf = (brutto: boolean) => `Einzelpreis ${brutto ? "brutto" : "netto"}`;

/**
 * Meldung eines Felds der Position aus useSubmitCheck. Rot erst, wenn eine Aktion an ihm scheitert (Speichern,
 * Festschreiben, Als Artikel speichern), nicht schon beim Verlassen der Position (#355)
 */
const zellenFehler =
  (editor: InvoiceEditorModel, line: LineState) =>
  (feld: PositionsFeld): string | undefined =>
    editor.error(positionsSchluessel(line.key, feld)) ?? undefined;

/**
 * Eine Position: vorn Bezeichnung, Beschreibung und die Knöpfe zum Ergänzen, dahinter die Zahlen und Knöpfe. Ob beides
 * nebeneinander, untereinander oder die Zahlen in zwei Reihen stehen, entscheidet die Breite der Karte (styles.css, #358)
 */
export function EditorLineRow(props: { editor: InvoiceEditorModel; line: LineState; index: number; nummer: string; griff: ReactNode }) {
  const { editor, line, index, nummer, griff } = props;
  const { editable, quote, updateLine } = editor;
  const zelle = zellenFehler(editor, line);
  const overrun = confirmationOverrun(editor, line);
  return (
    <div className={quote && line.kind ? `line-row with-discount line-${line.kind}` : "line-row with-discount"} data-line-key={line.key}>
      {/* Griff und Nummer (wie die Spalte „Pos.“ auf dem Blatt: 3, im Angebot 1a, gegliedert 2.1, #2259) vorn, ⋯ und Mülleimer
          am Ende der Linie über der Position: Sie trennt die Positionen, und Art.-Nr. und Zahlen haben die ganze Breite (#355) */}
      <LineHeader
        griff={griff}
        nummer={nummer}
        pos
        zusatz={
          <KindTag
            kind={quote ? line.kind : null}
            mainNumber={line.kind === "alternative" ? mainNumberOf(nummer) : null}
            hidePrice={line.hidePrice}
            kaution={line.kaution}
            recurring={quote && line.recurring}
          />
        }
        aktionen={<InvoiceLineActions editor={editor} line={line} index={index} nummer={nummer} p={editor.parsed[index]!} />}
      />
      <div className="line-main">
        {/* Beschreibung und ihr Knopf stehen unter der Bezeichnung, bündig mit deren Feld */}
        <LineTitle editor={editor} line={line} nummer={nummer} fehler={zelle("bezeichnung")} anteilFehler={zelle("arbeitsanteil")}>
          {/* Wie auf dem Blatt: Bild zwischen Bezeichnung und Beschreibung */}
          {quote && <LineImage line={line} nummer={nummer} />}
          {editable && editor.kind === "rechnung" ? (
            <LineDetailWithRequired
              line={line}
              nummer={nummer}
              articles={editor.articles}
              error={editor.error}
              onChange={(detail) => updateLine(line.key, { detail })}
            />
          ) : (
            <LineDetailField lineNumber={nummer} value={line.detail} editable={editable} onChange={(detail) => updateLine(line.key, { detail })} />
          )}
        </LineTitle>
      </div>
      <LineZahlen
        line={line}
        nummer={nummer}
        parsed={editor.parsed[index]!}
        zelle={zelle}
        units={editor.units}
        amountLabel={editor.amountLabel}
        currencyCode={editor.currencyCode}
        grossPrices={editor.grossPrices}
        fixedRate={line.kaution ? 0 : editor.fixedRate}
        assetDisposal={editor.taxDetails?.assetDisposal ?? false}
        mitRabatt
        mengeHinweisId={overrun ? confirmationHintId(line.key) : undefined}
        update={(patch) => updateLine(line.key, patch)}
      />
      <DeliveryNoteHint editor={editor} line={line} />
      {nullPosition(editor.parsed[index]!) && <ZeroHint lineKey={line.key} />}
      {overrun && <ConfirmationHint lineKey={line.key} {...overrun} />}
    </div>
  );
}

/** Zahlen der Position, jede mit ihrem Namen darüber: Menge mit Einheit, Einzelpreis, USt, Rabatt, Betrag */
export function LineZahlen({
  line,
  nummer,
  parsed: p,
  zelle,
  units,
  amountLabel,
  currencyCode,
  grossPrices,
  fixedRate,
  assetDisposal,
  mitRabatt,
  preisHinweisId,
  mengeHinweisId,
  update,
}: {
  line: LineState;
  nummer: string;
  parsed: Parameters<typeof discountedLineAmount>[0] & { valid: boolean };
  zelle: (feld: PositionsFeld) => string | undefined;
  units: readonly string[];
  amountLabel: string;
  currencyCode: string;
  grossPrices: boolean;
  fixedRate: LineState["taxRate"] | null;
  /** Verkauf aus dem Anlagevermögen, für das Erlöskonto am Satz; undefined, wo kein Erlös gebucht wird */
  assetDisposal?: boolean | undefined;
  mitRabatt: boolean;
  /** Id eines Hinweises zum Einzelpreis unter der Position */
  preisHinweisId?: string | undefined;
  /** Id eines Hinweises zur Menge unter der Position */
  mengeHinweisId?: string | undefined;
  update: (patch: Partial<LineState>) => void;
}) {
  const konten = useKonten();
  // Die Nummer steht unter dem Satz in der Liste, nicht im schmalen Feld; ohne wählbaren Satz nennt sie „Umsatzsteuer“
  const saetze =
    konten && fixedRate === null && assetDisposal !== undefined
      ? STEUERSAETZE.map((s) => ({ ...s, description: `Konto ${revenueAccount(konten.kontenrahmen, "regulaer", Number(s.value), assetDisposal)}` }))
      : STEUERSAETZE;
  return (
    <div className={mitRabatt ? "line-zahlen" : "line-zahlen line-zahlen-ohne-rabatt"}>
      <QuantityUnitField
        cell
        lineNumber={nummer}
        quantity={line.quantity}
        unit={line.unit}
        units={units}
        error={zelle("menge")}
        describedBy={mengeHinweisId}
        onQuantity={(quantity) => update({ quantity })}
        onUnit={(unit) => update({ unit })}
      />
      {/* Am Handy der kurze Name, damit er nicht umbricht und das Feld tiefer setzt */}
      <Field
        className="line-cell"
        label={
          <>
            <span className="label-lang">{einzelpreisKopf(grossPrices)}</span>
            <span className="label-kurz">Preis {grossPrices ? "brutto" : "netto"}</span>
          </>
        }
        error={zelle("einzelpreis")}
        describedBy={nullPosition(p) ? zeroHintId(line.key) : preisHinweisId}
      >
        {(control) => (
          // Währung als Zeichen im Feld; der zugängliche Name nennt sie schon
          <span className="feld-waehrung" data-waehrung={currencyCode === "EUR" ? "€" : currencyCode}>
            <input
              {...control}
              className="num"
              inputMode="decimal"
              aria-label={`${einzelpreisKopf(grossPrices)} Position ${nummer} in ${currencyCode === "EUR" ? "Euro" : currencyCode}`}
              value={line.unitPrice}
              placeholder="0,00"
              onChange={(e) => update({ unitPrice: e.target.value })}
            />
          </span>
        )}
      </Field>
      <Field label="USt" className="line-cell line-steuersatz">
        {(control) => (
          <Select
            {...control}
            label={`Steuersatz Position ${nummer}`}
            value={String(fixedRate ?? line.taxRate)}
            options={saetze}
            disabled={fixedRate !== null}
            onChange={(rate) => update({ taxRate: Number(rate) as 1900 | 700 | 0 })}
          />
        )}
      </Field>
      {/* Immer da statt hinter „Rabatt hinzufügen“: Die Spalte steht so in jeder Position gleich. Der Platzhalter nennt
          beide Formen, weil eine Zahl ohne „%“ als Betrag gilt */}
      {mitRabatt && (
        <Field className="line-cell" label="Rabatt" error={zelle("rabatt")}>
          {(control) => (
            <input
              {...control}
              className="num"
              value={line.kaution ? "" : line.discount}
              // Laufende Positionen haben keinen Rabatt (#4218); ein schon eingetragener bleibt änderbar
              disabled={line.kaution || (line.recurring && !line.discount)}
              placeholder={line.kaution || line.recurring ? undefined : "5 % / 30 €"}
              autoComplete="off"
              aria-label={`Rabatt Position ${nummer}, Prozent oder Betrag`}
              onChange={(e) => update({ discount: e.target.value })}
            />
          )}
        </Field>
      )}
      {/* Der Betrag steht, sobald Menge und Preis da sind; gedämpft, solange die Position unvollständig ist und nicht mitzählt */}
      <LineAmount label={amountLabel} offen={!p.valid}>
        {formatCurrency(discountedLineAmount(p), currencyCode)}
      </LineAmount>
    </div>
  );
}

/** Artikelnummer und Bezeichnung mit Artikelsuche */
function LineTitle({
  editor,
  line,
  nummer,
  fehler,
  anteilFehler,
  children,
}: {
  editor: InvoiceEditorModel;
  line: LineState;
  nummer: string;
  /** Meldung zur Bezeichnung, direkt unter ihr */
  fehler: string | undefined;
  /** Meldung zum Arbeitsanteil nach § 35a EStG */
  anteilFehler: string | undefined;
  /** Unter der Bezeichnung: Beschreibung und „Beschreibung ergänzen“ */
  children: ReactNode;
}) {
  const { arbeitskostenAusweisen, articles, openNewArticle, pickArticle, updateLine } = editor;
  return (
    <div className={arbeitskostenAusweisen ? "line-title with-kind" : "line-title"}>
      {/* Wie die Zahlen mit ihrem Namen darüber, wie im Beleg (#355) */}
      <ItemNumberField cell lineNumber={nummer} value={line.itemNumber} onChange={(itemNumber) => updateLine(line.key, { itemNumber })} />
      <LineNameField
        cell
        lineNumber={nummer}
        value={line.description}
        error={fehler}
        articles={articles}
        onInput={(description) => updateLine(line.key, { description })}
        onPick={(article) => pickArticle(line.key, article)}
        onCreate={(description) => openNewArticle(line, description)}
      />
      {arbeitskostenAusweisen && !line.kaution && (
        <ArbeitskostenZelle nummer={nummer} line={line} error={anteilFehler} onChange={(patch) => updateLine(line.key, patch)} />
      )}
      <div className="line-unter-name">{children}</div>
    </div>
  );
}

/**
 * Menü und Mülleimer einer Position in Rechnung und Angebot (LineActions). Steht die Position schon im Katalog, fehlt
 * „Als Artikel speichern“; stimmt sie nicht, meldet der Knopf die Fehler an ihren Feldern. An der einzigen Position fehlt
 * „Entfernen“ (DESIGN.md, Gesperrte Knöpfe)
 */
function InvoiceLineActions(props: { editor: InvoiceEditorModel; line: LineState; index: number; nummer: string; p: InvoiceEditorModel["parsed"][number] }) {
  const { editor, line, index, nummer, p } = props;
  const { articles, busy, grossPrices, language, lines, pruefePosition, quote, setDirty, setLines, storeAsArticle, updateLine } = editor;
  const vertrieb = useVertrieb();
  // Verglichen mit den Texten, die der Artikel in der Sprache des Belegs einfügt (#2150)
  const inCatalog = articles.some((a) => wieArtikel(p, a, language) && a.unitPrice === p.unitPrice && a.unit === p.unit && a.priceIncludesTax === grossPrices);
  return (
    <LineActions
      art="Position"
      nummer={nummer}
      // Einfügen, dann wie die Position auf dem Blatt steht, zuletzt was außerhalb des Belegs wirkt (Katalog), #355
      menue={[
        ...duplizierenAktionen(lines.length, () => {
          const key = newLineKey();
          // Nur die Rechnung fragt die Pflichtfelder ab, im Angebot bleibt die Zeile stehen
          setLines((prev) => duplizierePositionOhneWerte(prev, line.key, key, editor.kind === "rechnung" ? articles : []));
          setDirty(true);
        }),
        ...lineLayoutActions(line, (patch) => updateLine(line.key, patch), quote || line.hidePrice ? undefined : PREIS_AUSBLENDEN_HINWEIS, {
          ueberschrift: line.kind !== "alternative",
        }),
        ...(quote ? lineImageActions(line, (patch) => updateLine(line.key, patch)) : []),
        ...(quote ? kindActions(editor, index, positionNumbers(lines, quote, editor.groupedNumbering)) : kautionActions(editor, line)),
        ...(inCatalog || vertrieb
          ? []
          : [
              {
                key: "artikel",
                label: "Als Artikel speichern",
                trenner: true,
                disabled: busy || line.kaution === true,
                ...(line.kaution ? { hinweis: "Artikel kennen keine Kaution" } : {}),
                onSelect: () => pruefePosition(line.key) && storeAsArticle(p),
              },
            ]),
      ]}
      entfernen={canRemoveLine(editor, index) ? () => removeLine(editor, line.key) : null}
      platzHalten={lines.length > 1}
    />
  );
}
