import { computeInvoiceTotals, formatEuro, groupedQuoteLineNumbers, discountedLineAmount, lineSubtotals, type PriceMode } from "@haben/core";
import { useState } from "react";
import type { PlaceholderGroup } from "../lib/placeholders.ts";
import { insertCatalogLine, lineWithArticle } from "../lib/artikel-position.ts";
import { newLineKey, positionsSchluessel, updateEditorLine } from "../lib/editor-lines.ts";
import { type ArticleOption, CatalogCombobox } from "./ArticleCombobox.tsx";
import { duplizierePositionOhneWerte, ohneVorgaben } from "../lib/pflichtfelder-editor.ts";
import { ohneRabatt, rabattNichtUebernommen } from "../lib/serien-artikel.ts";
import { AddButton } from "./AddButton.tsx";
import { BelegText } from "./BelegText.tsx";
import { EINZEILIG_AB, EINZEILIG_AB_MIT_ARBEITSKOSTEN, PREISE, Summen, usePositionenBreite } from "./InvoiceEditorLines.tsx";
import { AddTextLine, Belegpositionsgrenze, duplizierenAktionen, GroupedNumberingField } from "./LineLayout.tsx";
import { LineRows } from "./LineRows.tsx";
import { type LineCatalog, type LineState, newLine, type ParsedLine, RecurringLineRow } from "./RecurringLines.tsx";
import { AddLineButton } from "./LineFields.tsx";
import { Segmented } from "./Segmented.tsx";
import type { TextBlockOption } from "./TextBlockField.tsx";

/*
 * Karte „Positionen“ der Serie und der Auftragsbestätigung, aufgebaut wie im Rechnungseditor (InvoiceEditorLines.tsx,
 * DESIGN.md, Beleg-Editoren): im Kopf Netto oder Brutto, Kopftext, die Positionen, darunter „Position hinzufügen“,
 * „Überschrift“ und „Zwischensumme“, die Summen wie auf dem Blatt und der Fußtext. Beide kennen den Artikelkatalog, einen
 * Positionsrabatt nur die direkte Bestätigung.
 */

type LinesCardProps = {
  positionen: {
    lines: LineState[];
    setLines: (update: (prev: LineState[]) => LineState[]) => void;
    parsed: ParsedLine[];
  };
  /** mitRabatt: Positionen haben ein Feld für den Rabatt und übernehmen den Rabatt je Kunde */
  catalog: { articles: ArticleOption[]; language: "de" | "en"; mitRabatt: boolean };
  preise: {
    /** Die Behandlung lässt nur 0 % zu, die USt steht gesperrt */
    special: boolean;
    /** Wie in `LineZahlen` (InvoiceEditorLineRow.tsx) */
    assetDisposal?: boolean | undefined;
    /** Netto oder Brutto; null, wenn die Behandlung keine Umsatzsteuer ausweist und die Preise netto gelten */
    priceMode: PriceMode | null;
    setPriceMode: (mode: PriceMode) => void;
  };
  units: readonly string[];
  /** Fehler je Feld aus useSubmitCheck */
  error: (key: string) => string | undefined;
  texte: {
    intro: string;
    note: string;
    setIntro: (text: string) => void;
    setNote: (text: string) => void;
    blocks: TextBlockOption[];
    contactId: string | null;
    /** Hinweis an Kopf- und Fußtext, welche Platzhalter gelten */
    platzhalterHinweis: string;
    /** Platzhalter für Kopf- und Fußtext, am Knopf des Feldnamens und nach „{“ */
    platzhalter: readonly PlaceholderGroup[];
    /** Namen, die die Ersetzung kennt, auch wenn sie nicht angeboten werden; nur andere meldet das Feld als unbekannt */
    platzhalterNamen: readonly string[];
  };
  /** Gegliedert nummeriert (#2259); fehlt, wo es keine gegliederten Nummern gibt */
  gegliedert?: { an: boolean; setAn: (an: boolean) => void };
  /** Auswahl „Material oder Arbeit“ je Position (§ 35a EStG) */
  arbeitskosten: boolean;
  /** Unter „Preis ausblenden“, wo eine Rechnung entsteht */
  preisHinweis?: string;
  duplizieren?: boolean;
  /** Pflichtfelder der Artikel abfragen (#1142), wo aus den Positionen eine Rechnung entsteht */
  pflichtfelder?: boolean;
  /** Name der letzten Summe, etwa „Gesamtbetrag“ */
  summe: string;
};

/** Einfügen in eine bestehende Position (`ziel`) oder über den Knopf unter der Liste */
function catalogSelection(props: LinesCardProps, ziel?: LineState): LineCatalog {
  const {
    catalog: { articles, language, mitRabatt },
    positionen: { setLines },
    preise: { priceMode },
  } = props;
  const contactId = props.texte.contactId ?? "";
  return {
    articles,
    mitRabatt,
    rabattHinweis: ziel && !mitRabatt ? rabattNichtUebernommen(ziel, { articles, contactId, mode: priceMode }) : null,
    onPick(article) {
      const fill = (line: LineState) => {
        // Den Satz des Artikels behalten: 0 % setzt erst das Lesen der Position, nach einem Wechsel zurück auf „Regulär“ gilt er wieder
        const filled = lineWithArticle(ohneVorgaben(line, articles, language), article, contactId, language, priceMode, null);
        return mitRabatt ? filled : ohneRabatt(filled);
      };
      if (ziel) {
        setLines((prev) => prev.map((line) => (line.key === ziel.key ? fill(line) : line)));
      } else {
        const line = fill(newLine(undefined));
        setLines((prev) => insertCatalogLine(prev, line));
      }
    },
  };
}

function entfernenUndDuplizieren({ positionen: { lines, setLines }, ...props }: LinesCardProps, line: LineState) {
  // Wo die Karte die Pflichtfelder nicht abfragt, bleibt ihre Zeile in der Kopie stehen
  const articles = props.pflichtfelder ? props.catalog.articles : [];
  const duplizieren = () => {
    const key = newLineKey();
    setLines((prev) => duplizierePositionOhneWerte(prev, line.key, key, articles));
  };
  return {
    remove: lines.length > 1 ? () => setLines((prev) => prev.filter((l) => l.key !== line.key)) : null,
    duplicateActions: props.duplizieren ? duplizierenAktionen(lines.length, duplizieren) : [],
  };
}

export function LinesCard(props: LinesCardProps) {
  const {
    positionen: { lines, setLines, parsed },
    preise: { priceMode, setPriceMode, special, assetDisposal },
    texte,
  } = props;
  const grossPrices = priceMode === "brutto";
  const rahmen = usePositionenBreite(props.arbeitskosten ? EINZEILIG_AB_MIT_ARBEITSKOSTEN : EINZEILIG_AB);
  // Seltenes steht als leiser Knopf da, bis es gebraucht wird; was einen Wert hat, bleibt stehen
  const [zeigt, setZeigt] = useState({ kopf: texte.intro.trim() !== "", fuss: texte.note.trim() !== "" });
  const grouped = props.gegliedert?.an ?? false;
  const nummern = groupedQuoteLineNumbers(lines, grouped);
  const updateLine = (key: number, patch: Partial<LineState>) =>
    setLines((prev) => prev.map((line) => (line.key === key ? updateEditorLine(line, patch) : line)));
  // Zwischensummen wie auf dem Blatt (#2084); eine unvollständige Position zählt wie in der Summe noch nicht mit
  const subtotals = lineSubtotals(parsed, (p) => (p.valid ? discountedLineAmount(p) : 0), undefined, grouped);
  const totals = computeInvoiceTotals(
    parsed.filter((p) => p.valid),
    priceMode ?? "netto",
  );
  const text = (art: "kopf" | "fuss") => (
    <BelegText
      art={art}
      offen={zeigt[art]}
      onOeffnen={() => setZeigt((bisher) => ({ ...bisher, [art]: true }))}
      hint={texte.platzhalterHinweis}
      value={art === "kopf" ? texte.intro : texte.note}
      onChange={art === "kopf" ? texte.setIntro : texte.setNote}
      blocks={texte.blocks}
      contactId={texte.contactId}
      placeholders={texte.platzhalter}
      known={texte.platzhalterNamen}
    />
  );
  return (
    <section className="card card-editor positionen-karte-beleg" aria-labelledby="lines-heading">
      <div className="editor-karten-kopf">
        <h2 id="lines-heading">Positionen</h2>
        {priceMode && (
          <span className="positionen-basis">
            <span className="small muted" aria-hidden="true">
              Preise
            </span>
            <Segmented label="Preise der Positionen" options={PREISE} value={priceMode} onChange={setPriceMode} />
          </span>
        )}
      </div>
      {text("kopf")}
      <div className="positionen-beleg-rahmen" ref={rahmen.ref} data-breite={rahmen.step}>
        <LineRows
          lines={lines}
          setLines={setLines}
          nummern={nummern}
          grouped={grouped}
          subtotals={subtotals}
          updateHeading={(key, heading) => updateLine(key, { heading })}
          updateTextAfter={(key, textAfter) => updateLine(key, { textAfter })}
          removeLayout={(key, was) => updateLine(key, was === "ueberschrift" ? { heading: null } : { subtotalAfter: false })}
          renderLine={(line, index, griff) => (
            <RecurringLineRow
              key={line.key}
              zeile={{ line, parsed: parsed[index]!, nummer: nummern[index]!, griff, meldung: (feld) => props.error(positionsSchluessel(line.key, feld)) }}
              catalog={catalogSelection(props, line)}
              special={special}
              assetDisposal={assetDisposal}
              grossPrices={grossPrices}
              amountLabel={grossPrices ? "Gesamt brutto" : "Gesamt netto"}
              units={props.units}
              arbeitskosten={props.arbeitskosten}
              preisHinweis={props.preisHinweis}
              pflichtfeldFehler={props.pflichtfelder ? props.error : undefined}
              aktionen={{ update: (patch) => updateLine(line.key, patch), ...entfernenUndDuplizieren(props, line) }}
            />
          )}
        />
        {props.duplizieren && <Belegpositionsgrenze anzahl={lines.length} />}
        <Aktionen lines={lines} setLines={setLines} updateLine={updateLine} catalog={catalogSelection(props)} />
        {props.gegliedert && <GroupedNumberingField lines={lines} checked={grouped} onChange={props.gegliedert.setAn} />}
        <Summen
          geld={formatEuro}
          netto={totals.net}
          brutto={totals.gross}
          steuern={priceMode ? totals.taxes : null}
          name={props.summe}
          hinweis={null}
          rabatt={null}
        />
      </div>
      {text("fuss")}
    </section>
  );
}

/** Höchstens so viele Positionen nimmt der Server an */
const MAX_POSITIONEN = 200;

/** Unter den Positionen: neue Position, Überschrift, Zwischensumme; wie im Rechnungseditor (PositionenAktionen) */
function Aktionen(props: {
  catalog: LineCatalog;
  lines: LineState[];
  setLines: (update: (prev: LineState[]) => LineState[]) => void;
  updateLine: (key: number, patch: Partial<LineState>) => void;
}) {
  const { lines, setLines, updateLine } = props;
  const anhaengen = (patch: Partial<LineState> = {}) => setLines((prev) => [...prev, { ...newLine(prev.at(-1)), ...patch }]);
  const voll = lines.length >= MAX_POSITIONEN;
  return (
    // Linie darüber schließt die letzte Position ab: Die Knöpfe gehören zur Liste, nicht zu ihr (#355)
    <div className="actions positionen-aktionen">
      {!voll && <AddLineButton onClick={() => anhaengen()} />}
      {!voll && props.catalog.articles.length > 0 && <CatalogCombobox articles={props.catalog.articles} onPick={props.catalog.onPick} />}
      {!voll && (
        <AddButton
          name="Position mit Überschrift hinzufügen"
          onClick={() => anhaengen({ heading: "" })}
          fokus={() => [...document.querySelectorAll<HTMLElement>("input.line-heading")].at(-1)}
        >
          Überschrift
        </AddButton>
      )}
      <AddTextLine last={lines.at(-1)} update={updateLine} />
      {/* Fehlt, solange die letzte Position schon eine hat, statt gesperrt ohne Grund dazustehen (DESIGN.md, Gesperrte Knöpfe) */}
      {lines.length > 0 && lines.at(-1)?.subtotalAfter !== true && (
        <AddButton
          name="Zwischensumme nach der letzten Position hinzufügen"
          fokus={() => [...document.querySelectorAll<HTMLElement>(".line-subtotal-row > .btn-danger")].at(-1)}
          onClick={() => {
            const letzte = lines.at(-1);
            if (letzte) updateLine(letzte.key, { subtotalAfter: true });
          }}
        >
          Zwischensumme
        </AddButton>
      )}
    </div>
  );
}
