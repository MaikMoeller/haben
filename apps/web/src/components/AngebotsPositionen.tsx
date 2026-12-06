import {
  alternativeInsertIndex,
  alternativeOutOrder,
  canOfferAsOptional,
  canRemoveQuoteLine,
  followingAlternatives,
  formatEuro,
  groupedQuoteLineNumbers,
  type QuoteLineKind,
  withoutQuoteLine,
  withQuoteLineKind,
} from "@haben/core";
import { editorPositionDuplizieren, emptyLine, type LineState } from "../lib/editor-lines.ts";
import { Icon } from "./Icon.tsx";
import { type ActionMenuItem, MoreActionsMenu } from "./MoreActionsMenu.tsx";
import type { InvoiceEditorModel } from "./use-invoice-editor.ts";

/*
 * Positionen im Angebot (#358): Statt einer Auswahl „Art“ legt man optionale Positionen und Alternativen gezielt an und
 * stellt sie im Menü der Position um. Die Regeln (Nummern 1a, 1b, wer mitwandert, wer nachrückt) stehen in
 * angebotspositionen.ts.
 */

type Editor = Pick<InvoiceEditorModel, "lines" | "setLines" | "setDirty" | "fixedRate" | "quote">;

const kindsOf = (lines: readonly LineState[]) => lines.map((l) => l.kind);
const withKinds = (lines: LineState[], kinds: readonly (QuoteLineKind | null)[]) => lines.map((l, i) => (l.kind === kinds[i] ? l : { ...l, kind: kinds[i]! }));

/** Nummern der Positionen wie auf dem Blatt: im Angebot mit 1a, gegliedert 2.1 (#2259) */
export function positionNumbers(lines: readonly LineState[], quote: boolean, grouped: boolean): string[] {
  return groupedQuoteLineNumbers(quote ? lines : lines.map((l) => ({ ...l, kind: null })), grouped);
}

function newLine(editor: Editor, kind: QuoteLineKind | null, like: LineState | undefined): LineState {
  return { ...emptyLine(like?.unit ?? "Std.", editor.fixedRate ?? like?.taxRate ?? 1900), kind };
}

/** Position entfernen; im Angebot rückt die erste Alternative an die Stelle ihrer Hauptposition */
export function removeLine(editor: Editor, key: number) {
  editor.setLines((prev) => {
    const index = prev.findIndex((l) => l.key === key);
    const rest = prev.filter((l) => l.key !== key);
    return editor.quote ? withKinds(rest, withoutQuoteLine(kindsOf(prev), index)) : rest;
  });
  editor.setDirty(true);
}

export function duplizierePosition(editor: Editor, key: number) {
  editor.setLines(editorPositionDuplizieren(key));
  editor.setDirty(true);
  fokusAufMenue(key);
}

/** Nummer der Hauptposition einer Alternative: „1“ aus „1a“ */
export const mainNumberOf = (nummer: string) => nummer.replace(/[a-z]$/, "");

/**
 * Nach dem Umstellen wechselt die Zeile oft den Block zum Verschieben, und React hängt sie neu ein; der Fokus geht dann
 * zurück auf ihr Menü `⋯`
 */
function fokusAufMenue(key: number) {
  requestAnimationFrame(() => {
    if (document.activeElement === document.body) {
      document.querySelector<HTMLButtonElement>(`[data-line-key="${key}"] .line-actions .more-actions-menu > button`)?.focus();
    }
  });
}

/**
 * Umstellen im Menü der Position: optional oder fest anbieten, eine Alternative als eigene Position. Folgen einer Alternative weitere
 * derselben Hauptposition, gibt es zwei Wege: hinter die Gruppe (die übrigen bleiben bei der Hauptposition) oder an ihrer
 * Stelle (die folgenden gehören dann zu ihr). An der letzten Position, die zählt, fehlt „Als optional anbieten“.
 */
export function kindActions(editor: Editor, index: number, nummern: readonly string[]): ActionMenuItem[] {
  const kinds = kindsOf(editor.lines);
  const key = editor.lines[index]!.key;
  const aendern = (update: (prev: LineState[]) => LineState[]) => {
    editor.setLines(update);
    editor.setDirty(true);
    fokusAufMenue(key);
  };
  const umstellen = (kind: QuoteLineKind | null) => aendern((prev) => withKinds(prev, withQuoteLineKind(kindsOf(prev), index, kind)));
  if (kinds[index] === null) {
    return canOfferAsOptional(kinds, index) ? [{ key: "optional", label: "Als optional anbieten", trenner: true, onSelect: () => umstellen("optional") }] : [];
  }
  const folgende = kinds[index] === "alternative" ? followingAlternatives(kinds, index) : [];
  if (folgende.length === 0) {
    const label = kinds[index] === "optional" ? "Fest anbieten" : "Als eigene Position";
    return [{ key: "summe", label, trenner: true, onSelect: () => umstellen(null) }];
  }
  const nachher = folgende.map((i) => nummern[i]!);
  return [
    {
      key: "summe-hinter",
      label: `Als eigene Position hinter Pos. ${mainNumberOf(nummern[index]!)}`,
      trenner: true,
      onSelect: () => aendern((prev) => alternativeOutOrder(kindsOf(prev), index).map((i) => (i === index ? { ...prev[i]!, kind: null } : prev[i]!))),
    },
    {
      key: "summe-mit",
      label: `Als eigene Position, mit ${nachher.join(", ")} als ${nachher.length > 1 ? "Alternativen" : "Alternative"}`,
      onSelect: () => umstellen(null),
    },
  ];
}

/** Entfernen fehlt, wenn danach keine Position mehr zur Angebotssumme zählt */
export const canRemoveLine = (editor: Editor, index: number) => editor.lines.length > 1 && (!editor.quote || canRemoveQuoteLine(kindsOf(editor.lines), index));

/** „Alternative hinzufügen“ unter einer normalen Position: neue Zeile hinter ihrer letzten Alternative */
export function AlternativeHinzufuegen({ editor, index, nummer }: { editor: Editor; index: number; nummer: string }) {
  return (
    <button
      type="button"
      className="btn btn-ghost line-add-alternative"
      aria-label={`Alternative hinzufügen zu Position ${nummer}`}
      onClick={() => {
        editor.setLines((prev) => {
          const at = alternativeInsertIndex(kindsOf(prev), index);
          return [...prev.slice(0, at), newLine(editor, "alternative", prev[index]), ...prev.slice(at)];
        });
        editor.setDirty(true);
      }}
    >
      <Icon name="plus" size={16} /> Alternative hinzufügen
    </button>
  );
}

/** Unter der Liste: „Position hinzufügen“, im Angebot mit Pfeil für „Optionale Position hinzufügen“ */
export function PositionHinzufuegen({ editor }: { editor: Editor }) {
  const anhaengen = (kind: QuoteLineKind | null) => {
    editor.setLines((prev) => [...prev, newLine(editor, kind, prev.at(-1))]);
    editor.setDirty(true);
  };
  const knopf = (
    <button type="button" className="btn btn-dashed" onClick={() => anhaengen(null)}>
      <Icon name="plus" size={16} /> Position hinzufügen
    </button>
  );
  if (!editor.quote) return knopf;
  return (
    <div className="split-btn split-btn-dashed">
      {knopf}
      <MoreActionsMenu
        label="Weitere Arten von Positionen"
        icon="chevron-down"
        items={[{ key: "optional", label: "Optionale Position hinzufügen", onSelect: () => anhaengen("optional") }]}
      />
    </div>
  );
}

/** Kennzeile über einer optionalen Position oder Alternative, wie auf dem Blatt */
export function KindTag({ kind, mainNumber }: { kind: QuoteLineKind | null; mainNumber: string | null }) {
  if (kind === null) return null;
  return <p className="line-kind-tag">{kind === "alternative" && mainNumber ? `Alternative zu Pos. ${mainNumber}` : "Optional"}</p>;
}

/** Nummer wie auf dem Blatt (1, 1a, 1b) vorn in der Zeile, damit das Menü der Position sie nennen kann; die Felder tragen sie im Namen */
export function PositionsNummer({ nummer }: { nummer: string }) {
  return (
    <span className="line-number" aria-hidden="true">
      {nummer}
    </span>
  );
}

/**
 * Unter den Positionen: die Summe dessen, was zählt, nach dem Gesamtrabatt, wie im Angebot (#358). Der Hinweis steht, sobald
 * es optionale Positionen oder Alternativen gibt
 */
export function Angebotssumme({ betrag, brutto, ohne }: { betrag: number; brutto: boolean; ohne: boolean }) {
  return (
    <div className="angebotssumme">
      <span className="angebotssumme-name">Angebotssumme ({brutto ? "brutto" : "netto"})</span>
      <strong className="num">{formatEuro(betrag)}</strong>
      {ohne && <span className="angebotssumme-hinweis small muted">Optionale Positionen und Alternativen zählen nicht mit</span>}
    </div>
  );
}
